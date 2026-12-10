import { randomBytes, randomUUID } from 'node:crypto'
import { constants as fsConstants, lstatSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import type {
  ImageMimeType,
  OutputPlan,
  OutputTarget,
  ReferenceDescriptor,
} from '../types/image.js'
import { MAX_IMAGE_SIZE, MAX_OUTPUT_IMAGE_BYTES } from '../types/image.js'
import type { ImageOutputFormat } from '../types/mcp.js'
import type { Result } from '../types/result.js'
import { Err, Ok } from '../types/result.js'
import { FileOperationError, InputValidationError, SecurityError } from '../utils/errors.js'
import {
  DEFAULT_MIME_TYPE,
  detectCompleteImageMimeType,
  getExtensionFromMimeType,
  getMimeTypeFromExtension,
  pngHasAlphaChannel,
  reconcileFileNameExtension,
  SUPPORTED_EXTENSIONS,
} from '../utils/mimeUtils.js'
import { SecurityManager } from '../utils/security.js'
import { assertPublishedImageFits, buildPublishedImageResponse } from './responseBuilder.js'

const FILE_NAME_PREFIX = 'image' as const
const RANDOM_BYTES_LENGTH = 4 as const
const INPUT_IMAGE_READ_SIZE = 64 * 1024

const ERROR_MESSAGES = {
  SAVE_FAILED: 'Failed to save image file',
  DIRECTORY_CREATION_FAILED: 'Failed to create directory',
} as const

const OUTPUT_FORMATS = [
  ['image/png', 'png', '.png'],
  ['image/jpeg', 'jpeg', '.jpg'],
  ['image/webp', 'webp', '.webp'],
] as const satisfies readonly (readonly [ImageMimeType, ImageOutputFormat | 'webp', string])[]

function outputFormatForExtension(extension: string): ImageOutputFormat | 'webp' | undefined {
  const match = OUTPUT_FORMATS.find(([, , targetExtension]) => targetExtension === extension)
  return extension === '.jpeg' ? 'jpeg' : match?.[1]
}

function assertOutputTargetWritable(filePath: string): void {
  const existing = lstatSync(filePath, { throwIfNoEntry: false })
  if (existing && (!existing.isFile() || existing.isSymbolicLink())) {
    throw new FileOperationError(
      'Failed to prepare image target: Output path must be a regular file'
    )
  }
}

function validatePublishedImage(
  imageData: Buffer,
  target: OutputTarget,
  maxImageBytes: number
): ImageMimeType {
  const mimeType = detectCompleteImageMimeType(imageData)
  if (
    mimeType === undefined ||
    mimeType !== target.mimeType ||
    imageData.length > Math.min(MAX_OUTPUT_IMAGE_BYTES, maxImageBytes)
  ) {
    throw new InputValidationError(
      'The final image failed output validation',
      'Retry the request and check the image provider response format and size.'
    )
  }
  return mimeType
}

const INPUT_IMAGE_OPEN_FLAGS =
  fsConstants.O_RDONLY |
  (typeof fsConstants.O_NONBLOCK === 'number' ? fsConstants.O_NONBLOCK : 0) |
  (typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0)

export interface InputImage {
  data: Buffer
  mimeType: string
}

export interface CreateOutputPlanOptions {
  readonly outputDir: string
  readonly fileName?: string
  readonly outputFormat?: ImageOutputFormat
  readonly provider: string
  readonly model: string
}

export interface PublishImageOptions {
  readonly signal: AbortSignal
  readonly maxImageBytes: number
  readonly provider: string
  readonly model: string
  readonly processingTime: number | (() => number)
}

/** Resolve and size-check every possible result target before making an upstream request. */
export function createOutputPlan(options: CreateOutputPlanOptions): OutputPlan {
  const outputDir = path.resolve(options.outputDir)
  const security = new SecurityManager()
  const preferred = options.fileName
    ? security.sanitizeFilename(path.basename(options.fileName))
    : generateFileName()
  const requested = options.fileName ? path.extname(preferred).toLowerCase() : ''
  const extensionFormat = outputFormatForExtension(requested)
  if (options.outputFormat && extensionFormat && options.outputFormat !== extensionFormat) {
    throw new InputValidationError(
      'outputFormat and fileName extension must match',
      'Use the same image format in outputFormat and the fileName extension.'
    )
  }
  const selectedFormat = options.outputFormat ?? extensionFormat
  const targets: Partial<Record<ImageMimeType, OutputTarget>> = {}
  for (const [mimeType, format] of OUTPUT_FORMATS) {
    if (options.outputFormat && format !== selectedFormat) {
      continue
    }
    const candidateName =
      extensionFormat && selectedFormat === extensionFormat
        ? reconcileFileNameExtension(preferred, mimeType)
        : reconcileFileNameExtension(preferred.replace(/\.[^.]*$/u, ''), mimeType)
    const extension = path.extname(candidateName)
    const fileName = candidateName.slice(0, -extension.length) + extension.toLowerCase()
    const filePath = path.join(outputDir, fileName)
    const target = {
      filePath,
      fileUri: pathToFileURL(filePath).href,
      fileName,
      mimeType,
    }
    assertOutputTargetWritable(filePath)
    assertPublishedImageFits({
      fileUri: target.fileUri,
      fileName,
      mimeType,
      provider: options.provider,
      model: options.model,
    })
    targets[mimeType] = target
  }
  return { directory: outputDir, targets }
}

/** Validate, stage, and atomically replace one target selected from the request's output plan. */
export async function publishImage(
  plan: OutputPlan,
  imageData: Buffer,
  outputPath: string,
  options: PublishImageOptions
): Promise<OutputTarget> {
  options.signal.throwIfAborted()
  const resolvedPath = path.resolve(outputPath)
  const target = Object.values(plan.targets).find(
    (candidate) => candidate?.filePath === resolvedPath
  )
  if (!target || path.dirname(resolvedPath) !== plan.directory) {
    throw new SecurityError('Image output path does not match the preflight output plan')
  }
  const mimeType = validatePublishedImage(imageData, target, options.maxImageBytes)
  await fs.mkdir(plan.directory, { recursive: true })
  const temporaryPath = path.join(plan.directory, `.image-${randomUUID()}.tmp`)
  let staged = false
  try {
    options.signal.throwIfAborted()
    const existing = await fs.lstat(resolvedPath).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return undefined
      }
      throw error
    })
    if (existing && !existing.isFile()) {
      throw new FileOperationError(
        'Failed to save image file: Output path is a symbolic link or other non-regular file'
      )
    }
    const fileHandle = await fs.open(temporaryPath, 'wx', 0o600)
    staged = true
    try {
      await fileHandle.writeFile(imageData)
      await fileHandle.sync()
    } finally {
      await fileHandle.close()
    }
    options.signal.throwIfAborted()
    if ((await fs.stat(temporaryPath)).size !== imageData.length) {
      throw new FileOperationError('Failed to save image file: Staged image is incomplete')
    }
    const latest = await fs.lstat(resolvedPath).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return undefined
      }
      throw error
    })
    if (latest && !latest.isFile()) {
      throw new FileOperationError('Failed to save image file: Output path must be a regular file')
    }
    buildPublishedImageResponse({
      fileUri: target.fileUri,
      fileName: target.fileName,
      mimeType,
      provider: options.provider,
      model: options.model,
      processingTime:
        typeof options.processingTime === 'function'
          ? options.processingTime()
          : options.processingTime,
    })
    options.signal.throwIfAborted()
    await fs.rename(temporaryPath, resolvedPath)
    return target
  } catch (error) {
    if (staged) {
      await fs.rm(temporaryPath, { force: true })
    }
    throw error
  }
}

function createInputImageSizeError(actualSize: number): InputValidationError {
  const sizeInMB = (actualSize / (1024 * 1024)).toFixed(1)
  const limitInMB = (MAX_IMAGE_SIZE / (1024 * 1024)).toFixed(1)
  return new InputValidationError(
    `Image size exceeds ${limitInMB}MB limit. Current size: ${sizeInMB}MB`,
    `Please compress your image or reduce its resolution to stay below ${limitInMB}MB`
  )
}

export async function readInputImage(inputPath: string): Promise<InputImage> {
  if (inputPath.includes('\0')) {
    throw new SecurityError('Null byte detected in file path')
  }
  if (inputPath.includes('..')) {
    throw new SecurityError('Path traversal attempt detected')
  }

  let realPath: string
  try {
    realPath = await fs.realpath(path.resolve(inputPath))
  } catch (error) {
    throw new SecurityError('File path cannot be resolved', { cause: error })
  }

  const extension = path.extname(realPath).toLowerCase()
  if (!SUPPORTED_EXTENSIONS.includes(extension)) {
    throw new SecurityError(`Unsupported file extension: ${extension}`)
  }

  const fileHandle = await fs.open(realPath, INPUT_IMAGE_OPEN_FLAGS)
  try {
    const stats = await fileHandle.stat()
    if (!stats.isFile()) {
      throw new InputValidationError(
        'Input image must be a regular file',
        'Please provide a path to a regular PNG, JPEG, or WebP image file'
      )
    }
    if (stats.size > MAX_IMAGE_SIZE) {
      throw createInputImageSizeError(stats.size)
    }

    // The extra byte detects growth beyond the size reported by stat or the limit.
    let boundedBuffer = Buffer.alloc(stats.size + 1)
    let observedBytes = 0
    for (;;) {
      const readLength = Math.min(INPUT_IMAGE_READ_SIZE, boundedBuffer.length - observedBytes)
      const { bytesRead } = await fileHandle.read(boundedBuffer, observedBytes, readLength, null)
      if (bytesRead === 0) {
        break
      }

      observedBytes += bytesRead
      if (observedBytes > MAX_IMAGE_SIZE) {
        throw createInputImageSizeError(observedBytes)
      }
      if (observedBytes === boundedBuffer.length) {
        const grownBuffer = Buffer.alloc(Math.min(boundedBuffer.length * 2, MAX_IMAGE_SIZE + 1))
        boundedBuffer.copy(grownBuffer)
        boundedBuffer = grownBuffer
      }
    }

    return {
      data: boundedBuffer.subarray(0, observedBytes),
      mimeType: getMimeTypeFromExtension(extension),
    }
  } finally {
    await fileHandle.close()
  }
}

/** Read one validated reference path and preserve the metadata needed by its adapter. */
export async function readBoundInputImage(
  inputPath: string
): Promise<import('../types/image.js').LoadedImageReference> {
  const image = await readInputImage(inputPath)
  const mimeType = detectCompleteImageMimeType(image.data)
  if (!mimeType || image.mimeType !== mimeType) {
    throw new InputValidationError(
      'Reference image has an invalid or mismatched format.',
      'Provide a complete PNG, JPEG, or WebP image with a matching extension.'
    )
  }
  return {
    data: image.data,
    mimeType,
    ...(mimeType === 'image/png' && { hasAlpha: pngHasAlphaChannel(image.data) }),
  }
}

function validateReferencePath(inputPath: string): void {
  if (inputPath.includes('\0')) {
    throw new SecurityError('Null byte detected in file path')
  }
  if (inputPath.includes('..')) {
    throw new SecurityError('Path traversal attempt detected')
  }
}

function fileIdentity(stats: { dev: number | bigint; ino: number | bigint; size: number }): string {
  return `${stats.dev}:${stats.ino}:${stats.size}`
}

/**
 * Capture reference metadata from an open handle without reading image bytes.
 * The queue holds only these descriptors; bytes are read after admission.
 */
export async function preflightReference(
  inputPath: string,
  inputIndex: number,
  allowedMimeTypes: readonly ImageMimeType[]
): Promise<ReferenceDescriptor> {
  validateReferencePath(inputPath)
  let realPath: string
  try {
    realPath = await fs.realpath(path.resolve(inputPath))
  } catch (error) {
    throw new SecurityError('File path cannot be resolved', { cause: error })
  }
  const extension = path.extname(realPath).toLowerCase()
  const expected = getMimeTypeFromExtension(extension)
  const expectedMime = allowedMimeTypes.find((mime) => mime === expected)
  if (expectedMime === undefined) {
    throw new InputValidationError(
      `Reference ${inputIndex}: unsupported format ${extension}.`,
      `Use ${allowedMimeTypes.join(', ')}.`
    )
  }
  const handle = await fs.open(realPath, INPUT_IMAGE_OPEN_FLAGS)
  try {
    const stats = await handle.stat()
    if (!stats.isFile()) {
      throw new InputValidationError(
        `Reference ${inputIndex}: input image must be a regular file.`,
        'Provide a regular PNG, JPEG, or WebP image.'
      )
    }
    if (stats.size > MAX_IMAGE_SIZE) {
      throw createInputImageSizeError(stats.size)
    }
    return {
      inputIndex,
      absolutePath: realPath,
      allowedMimeTypes,
      identity: fileIdentity(stats),
      byteLength: stats.size,
    }
  } finally {
    await handle.close()
  }
}

/**
 * After budget admission, reopen the descriptor and verify its identity, size,
 * actual MIME and EOF before returning the bounded image bytes.
 */
export async function readAdmittedReference(
  descriptor: ReferenceDescriptor
): Promise<import('../types/image.js').LoadedImageReference> {
  const handle = await fs.open(descriptor.absolutePath, INPUT_IMAGE_OPEN_FLAGS)
  try {
    const stats = await handle.stat()
    if (!stats.isFile() || fileIdentity(stats) !== descriptor.identity) {
      throw new InputValidationError(
        `Reference ${descriptor.inputIndex}: the file changed during the request.`,
        'Keep reference files unchanged while a request is in progress.'
      )
    }
    const boundedBuffer = Buffer.alloc(stats.size + 1)
    let observedBytes = 0
    for (;;) {
      const readLength = Math.min(INPUT_IMAGE_READ_SIZE, boundedBuffer.length - observedBytes)
      const { bytesRead } = await handle.read(boundedBuffer, observedBytes, readLength, null)
      if (bytesRead === 0) {
        break
      }
      observedBytes += bytesRead
      if (observedBytes > MAX_IMAGE_SIZE) {
        throw createInputImageSizeError(observedBytes)
      }
      if (observedBytes === boundedBuffer.length) {
        throw new InputValidationError(
          `Reference ${descriptor.inputIndex}: the file grew during the request.`,
          'Keep reference files unchanged while a request is in progress.'
        )
      }
    }
    const data = boundedBuffer.subarray(0, observedBytes)
    const mimeType = detectCompleteImageMimeType(data)
    if (!mimeType || !descriptor.allowedMimeTypes.includes(mimeType)) {
      throw new InputValidationError(
        `Reference ${descriptor.inputIndex}: invalid or mismatched image format.`,
        'Provide a complete image with a matching extension.'
      )
    }
    return {
      data,
      mimeType,
      ...(mimeType === 'image/png' && { hasAlpha: pngHasAlphaChannel(data) }),
    }
  } finally {
    await handle.close()
  }
}

async function ensureDirectoryExists(dirPath: string): Promise<Result<void, FileOperationError>> {
  try {
    await fs.mkdir(dirPath, { recursive: true })
    return Ok(undefined)
  } catch (error) {
    return Err(
      new FileOperationError(
        `${ERROR_MESSAGES.DIRECTORY_CREATION_FAILED}: ${error instanceof Error ? error.message : 'Unknown error'}`
      )
    )
  }
}

export function generateFileName(mimeType?: string): string {
  const timestamp = Date.now()
  const random = randomBytes(RANDOM_BYTES_LENGTH).toString('hex')
  const extension = getExtensionFromMimeType(mimeType ?? DEFAULT_MIME_TYPE)
  return `${FILE_NAME_PREFIX}-${timestamp}-${random}${extension}`
}

export async function saveImage(
  imageData: Buffer,
  outputPath: string
): Promise<Result<string, FileOperationError>> {
  try {
    const directory = path.dirname(outputPath)
    const dirResult = await ensureDirectoryExists(directory)
    if (!dirResult.success) {
      return Err(dirResult.error)
    }

    const existing = await fs.lstat(outputPath).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return undefined
      }
      throw error
    })
    if (existing?.isSymbolicLink()) {
      return Err(
        new FileOperationError(`${ERROR_MESSAGES.SAVE_FAILED}: Output path is a symbolic link`)
      )
    }

    // Rename the directory entry so a newly introduced symlink cannot redirect the write.
    const temporaryPath = path.join(directory, `.image-${randomUUID()}.tmp`)
    const fileHandle = await fs.open(temporaryPath, 'wx')
    try {
      try {
        await fileHandle.writeFile(imageData)
      } finally {
        await fileHandle.close()
      }
      await fs.rename(temporaryPath, outputPath)
    } catch (error) {
      await fs.rm(temporaryPath, { force: true })
      throw error
    }
    return Ok(outputPath)
  } catch (error) {
    return Err(
      new FileOperationError(
        `${ERROR_MESSAGES.SAVE_FAILED}: ${error instanceof Error ? error.message : 'Unknown error'}`
      )
    )
  }
}
