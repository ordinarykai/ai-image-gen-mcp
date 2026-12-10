import { randomBytes, randomUUID } from 'node:crypto'
import { type BigIntStats, constants as fsConstants, lstatSync } from 'node:fs'
import fs from 'node:fs/promises'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import { normalizeImage } from '../api/imageTransport.js'
import type {
  ImageMimeType,
  NormalizedImage,
  OutputPlan,
  OutputTarget,
  ReferenceDescriptor,
} from '../types/image.js'
import { MAX_IMAGE_SIZE } from '../types/image.js'
import type { ImageOutputFormat, McpToolResponse } from '../types/mcp.js'
import {
  InputValidationError,
  PublicImageError,
  ReferenceInputError,
  SecurityError,
} from '../utils/errors.js'
import {
  getExtensionFromMimeType,
  getMimeTypeForOutputFormat,
  getMimeTypeFromExtension,
  IMAGE_MIME_TYPES,
  inspectImage,
  reconcileFileNameExtension,
  SUPPORTED_EXTENSIONS,
} from '../utils/mimeUtils.js'
import { SecurityManager } from '../utils/security.js'
import { assertPublishedImageFits, buildPublishedImageResponse } from './responseBuilder.js'

const FILE_NAME_PREFIX = 'image' as const
const RANDOM_BYTES_LENGTH = 4 as const
const INPUT_IMAGE_READ_SIZE = 64 * 1024

function assertOutputTargetWritable(filePath: string): void {
  let existing: ReturnType<typeof lstatSync> | undefined
  try {
    existing = lstatSync(filePath, { throwIfNoEntry: false })
  } catch (cause) {
    throw outputWriteError(cause)
  }
  if (existing && (!existing.isFile() || existing.isSymbolicLink())) {
    throw outputWriteError()
  }
}

function outputWriteError(cause?: unknown): PublicImageError {
  const error = new PublicImageError(
    'FILE_WRITE_FAILED',
    'The image could not be saved.',
    'Check the output directory, file type, and write permissions.',
    { stage: 'write' }
  )
  error.cause = cause
  return error
}

async function assertRegularOutputFile(filePath: string): Promise<void> {
  try {
    if (!(await fs.lstat(filePath)).isFile()) {
      throw outputWriteError()
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return
    }
    throw error
  }
}

const INPUT_IMAGE_OPEN_FLAGS =
  fsConstants.O_RDONLY |
  (typeof fsConstants.O_NONBLOCK === 'number' ? fsConstants.O_NONBLOCK : 0) |
  (typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0)

export interface CreateOutputPlanOptions {
  readonly outputDir: string
  readonly fileName?: string
  readonly outputFormat?: ImageOutputFormat
  readonly defaultOutputFormat?: ImageOutputFormat
  readonly responseMimeTypes?: readonly ImageMimeType[]
  readonly provider: string
  readonly model: string
}

export interface PublishImageOptions {
  readonly signal: AbortSignal
  readonly checkActive?: () => void
  readonly maxImageBytes: number
  readonly transparentBackground?: boolean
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
  const fileMime = getMimeTypeFromExtension(path.extname(preferred))
  const format = options.outputFormat ?? options.defaultOutputFormat
  const selectedMime = format && getMimeTypeForOutputFormat(format)
  if (options.fileName && fileMime && options.outputFormat && fileMime !== selectedMime) {
    throw new InputValidationError(
      'outputFormat and fileName extension must match',
      'Use the same image format in outputFormat and the fileName extension.'
    )
  }
  const targets: Partial<Record<ImageMimeType, OutputTarget>> = {}
  for (const mimeType of IMAGE_MIME_TYPES) {
    if (
      (selectedMime && mimeType !== selectedMime) ||
      (options.responseMimeTypes && !options.responseMimeTypes.includes(mimeType))
    ) {
      continue
    }
    const candidateName = reconcileFileNameExtension(preferred, mimeType)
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
  if (Object.keys(targets).length === 0) {
    throw new PublicImageError(
      'UNSUPPORTED_OPTION',
      'The selected model cannot produce the requested format.',
      'Select a supported output format.'
    )
  }
  return { directory: outputDir, targets }
}

/** Validate, stage, and atomically replace one target selected from the request's output plan. */
export async function publishImage(
  plan: OutputPlan,
  image: Buffer | NormalizedImage,
  outputPath: string,
  options: PublishImageOptions
): Promise<McpToolResponse> {
  const checkActive = options.checkActive ?? ((): void => options.signal.throwIfAborted())
  checkActive()
  const resolvedPath = path.resolve(outputPath)
  const target = Object.values(plan.targets).find(
    (candidate) => candidate?.filePath === resolvedPath
  )
  if (!target || path.dirname(resolvedPath) !== plan.directory) {
    throw new SecurityError('Image output path does not match the preflight output plan')
  }
  const { data: imageData, mimeType } = normalizeImage(image, {
    declaredMimeType: target.mimeType,
    maxImageBytes: options.maxImageBytes,
    ...(options.transparentBackground && { transparentBackground: true }),
  })
  checkActive()
  const temporaryPath = path.join(plan.directory, `.image-${randomUUID()}.tmp`)
  let staged = false
  try {
    await fs.mkdir(plan.directory, { recursive: true })
    checkActive()
    await assertRegularOutputFile(resolvedPath)
    checkActive()
    const fileHandle = await fs.open(temporaryPath, 'wx', 0o600)
    staged = true
    try {
      await fileHandle.writeFile(imageData)
      await fileHandle.sync()
    } finally {
      await fileHandle.close()
    }
    checkActive()
    if ((await fs.stat(temporaryPath)).size !== imageData.length) {
      throw outputWriteError()
    }
    await assertRegularOutputFile(resolvedPath)
    const response = buildPublishedImageResponse({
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
    checkActive()
    await fs.rename(temporaryPath, resolvedPath)
    return response
  } catch (error) {
    if (staged) {
      await fs.rm(temporaryPath, { force: true }).catch((cause: unknown) => {
        checkActive()
        throw outputWriteError(cause)
      })
    }
    checkActive()
    if (error instanceof PublicImageError) {
      throw error
    }
    throw outputWriteError(error)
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

function fileIdentity(stats: BigIntStats): string {
  return `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`
}

function referenceChanged(inputIndex: number, cause?: unknown): ReferenceInputError {
  return new ReferenceInputError(
    inputIndex,
    'the file changed during the request.',
    'Keep reference files unchanged while a request is in progress.',
    { cause }
  )
}

function referenceAccessError(
  inputIndex: number,
  cause: unknown,
  action: 'resolve' | 'open'
): ReferenceInputError {
  const code = cause instanceof Error && 'code' in cause ? cause.code : undefined
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return new ReferenceInputError(
      inputIndex,
      'the file could not be found.',
      'Check the absolute path and provide an existing image file.',
      { cause }
    )
  }
  return new ReferenceInputError(
    inputIndex,
    action === 'resolve'
      ? 'the path could not be resolved.'
      : 'the file could not be opened for reading.',
    'Make sure the MCP server can read the file, or choose another reference image.',
    { cause }
  )
}

/**
 * Capture reference metadata from an open handle without reading image bytes.
 * The queue holds only these descriptors; bytes are read after admission.
 */
export async function preflightReference(
  inputPath: string,
  inputIndex: number,
  allowedMimeTypes: readonly ImageMimeType[],
  signal?: AbortSignal
): Promise<ReferenceDescriptor> {
  signal?.throwIfAborted()
  validateReferencePath(inputPath)
  let realPath: string
  try {
    realPath = await fs.realpath(path.resolve(inputPath))
  } catch (cause) {
    signal?.throwIfAborted()
    throw referenceAccessError(inputIndex, cause, 'resolve')
  }
  signal?.throwIfAborted()
  const extension = path.extname(realPath).toLowerCase()
  const expected = getMimeTypeFromExtension(extension)
  const expectedMime = allowedMimeTypes.find((mime) => mime === expected)
  if (expectedMime === undefined) {
    const extensions = SUPPORTED_EXTENSIONS.filter((suffix) =>
      allowedMimeTypes.some((mimeType) => mimeType === getMimeTypeFromExtension(suffix))
    )
    throw new ReferenceInputError(
      inputIndex,
      'unsupported format for this operation.',
      `Use a reference image with one of these extensions: ${extensions.join(', ')}.`
    )
  }
  const handle = await fs.open(realPath, INPUT_IMAGE_OPEN_FLAGS).catch((cause: unknown) => {
    signal?.throwIfAborted()
    throw referenceAccessError(inputIndex, cause, 'open')
  })
  try {
    signal?.throwIfAborted()
    const stats = await handle.stat({ bigint: true })
    signal?.throwIfAborted()
    if (!stats.isFile()) {
      throw new ReferenceInputError(
        inputIndex,
        'the input image must be a regular file.',
        'Provide a regular PNG, JPEG, or WebP image.'
      )
    }
    if (stats.size > MAX_IMAGE_SIZE) {
      throw new PublicImageError(
        'INPUT_LIMIT',
        'A reference image exceeds the size limit.',
        'Use a smaller reference image.',
        { inputIndex }
      )
    }
    return {
      inputIndex,
      absolutePath: realPath,
      mimeType: expectedMime,
      identity: fileIdentity(stats),
      byteLength: Number(stats.size),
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
  descriptor: ReferenceDescriptor,
  signal?: AbortSignal
): Promise<import('../types/image.js').LoadedImageReference> {
  signal?.throwIfAborted()
  const handle = await fs
    .open(descriptor.absolutePath, INPUT_IMAGE_OPEN_FLAGS)
    .catch((cause: unknown) => {
      signal?.throwIfAborted()
      throw referenceChanged(descriptor.inputIndex, cause)
    })
  try {
    signal?.throwIfAborted()
    const stats = await handle.stat({ bigint: true })
    signal?.throwIfAborted()
    if (!stats.isFile() || fileIdentity(stats) !== descriptor.identity) {
      throw referenceChanged(descriptor.inputIndex)
    }
    const data = Buffer.alloc(descriptor.byteLength)
    let observedBytes = 0
    while (observedBytes < data.length) {
      const readLength = Math.min(INPUT_IMAGE_READ_SIZE, data.length - observedBytes)
      const { bytesRead } = await handle.read(data, observedBytes, readLength, null)
      signal?.throwIfAborted()
      if (!bytesRead) {
        throw referenceChanged(descriptor.inputIndex)
      }
      observedBytes += bytesRead
    }
    const eof = await handle.read(Buffer.alloc(1), 0, 1, null)
    signal?.throwIfAborted()
    const finalStats = await handle.stat({ bigint: true })
    signal?.throwIfAborted()
    if (eof.bytesRead !== 0 || fileIdentity(finalStats) !== descriptor.identity) {
      throw referenceChanged(descriptor.inputIndex)
    }
    const image = inspectImage(data)
    if (image?.mimeType !== descriptor.mimeType) {
      throw new ReferenceInputError(
        descriptor.inputIndex,
        image
          ? 'the image does not match its file extension.'
          : 'the image is invalid or incomplete.',
        'Use a file whose extension matches the image, or re-export a complete image.'
      )
    }
    return { data, ...image }
  } finally {
    await handle.close()
  }
}

export function generateFileName(mimeType: ImageMimeType = 'image/png'): string {
  const timestamp = Date.now()
  const random = randomBytes(RANDOM_BYTES_LENGTH).toString('hex')
  const extension = getExtensionFromMimeType(mimeType)
  return `${FILE_NAME_PREFIX}-${timestamp}-${random}${extension}`
}
