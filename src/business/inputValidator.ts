import { extname, isAbsolute } from 'node:path'
import type { ListToolsResult } from '@modelcontextprotocol/sdk/types.js'
import type { ImageProvider, ModelCapabilities } from '../api/imageClient.js'
import type { GenerateImageRequest, InlineImageReference } from '../types/mcp.js'
import type { Result } from '../types/result.js'
import { Err, Ok } from '../types/result.js'
import { InputValidationError, PublicImageError } from '../utils/errors.js'
import {
  getMimeTypeForOutputFormat,
  getMimeTypeFromExtension,
  isImageOutputFormat,
  resolvePreferredOutputFormat,
} from '../utils/mimeUtils.js'
import { SecurityManager } from '../utils/security.js'

const PROMPT_MIN_LENGTH = 1
const PROMPT_MAX_LENGTH = 4000

export function validatePrompt(prompt: unknown): Result<string, InputValidationError> {
  if (typeof prompt !== 'string') {
    return Err(
      new InputValidationError(
        'Prompt must be a non-empty string',
        'Please provide a descriptive prompt for image generation.'
      )
    )
  }
  // JSON Schema counts Unicode code points. Preserve the original string for the provider.
  let length = 0
  for (const _ of prompt) {
    length += 1
  }
  if (length < PROMPT_MIN_LENGTH || length > PROMPT_MAX_LENGTH) {
    return Err(
      new InputValidationError(
        `Prompt must be between ${PROMPT_MIN_LENGTH} and ${PROMPT_MAX_LENGTH} characters. Current length: ${length}`,
        length === 0
          ? 'Please provide a descriptive prompt for image generation.'
          : `Please shorten your prompt by ${length - PROMPT_MAX_LENGTH} characters.`
      )
    )
  }

  if (prompt.trim().length === 0) {
    return Err(
      new InputValidationError(
        'Prompt must be a non-empty string',
        'Please provide a descriptive prompt for image generation.'
      )
    )
  }

  return Ok(prompt)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readOptionalString(input: Record<string, unknown>, field: string): string | undefined {
  const value = input[field]
  return typeof value === 'string' ? value : undefined
}

function readOptionalBoolean(input: Record<string, unknown>, field: string): boolean | undefined {
  const value = input[field]
  return typeof value === 'boolean' ? value : undefined
}

type GenerateImageSchema = ListToolsResult['tools'][number]['inputSchema']

interface ValidatedImageRequest {
  readonly operation: 'generate' | 'edit'
  readonly request: GenerateImageRequest
}

const MAX_REFERENCE_PATH_BYTES = 4096
export const PIXEL_SIZE_PATTERN = /^[1-9][0-9]*x[1-9][0-9]*$/u
const ENHANCEMENT_MIGRATION = 'Describe the desired result and reference roles in prompt.'
const FIELD_MIGRATIONS = new Map([
  ['model', 'Set IMAGE_MODEL in the deployment and restart the MCP server.'],
  ['provider', 'Set IMAGE_PROVIDER in the deployment and restart the MCP server.'],
  ['purpose', ENHANCEMENT_MIGRATION],
  ['category', ENHANCEMENT_MIGRATION],
  ['blendImages', ENHANCEMENT_MIGRATION],
  ['maintainCharacterConsistency', ENHANCEMENT_MIGRATION],
  ['useWorldKnowledge', ENHANCEMENT_MIGRATION],
  ['inputImagePath', 'Provide inputImagePaths as an array of absolute image file paths.'],
  ['inputImage', 'Provide inputImagePaths as an array of absolute image file paths.'],
  ['inputImageMimeType', 'Provide inputImagePaths as an array of absolute image file paths.'],
])

/** @public Shared by tools/list and runtime validation for the bound instance. */
export function createGenerateImageSchema(capabilities: ModelCapabilities): GenerateImageSchema {
  const operations = [capabilities.generate, capabilities.edit].filter((item) => item !== undefined)
  const sizes = [...new Set(operations.flatMap((item) => item.imageSizes))]
  const ratios = [...new Set(operations.flatMap((item) => item.aspectRatios))]
  const formats = [...new Set(operations.flatMap((item) => item.outputFormats))]
  const allowsPixels = operations.some((item) => item.allowsPixelSize)
  const imageSize = allowsPixels
    ? {
        type: 'string',
        anyOf: [...(sizes.length ? [{ enum: sizes }] : []), { pattern: PIXEL_SIZE_PATTERN.source }],
      }
    : { type: 'string', enum: sizes }
  return {
    type: 'object',
    additionalProperties: false,
    required: ['prompt'],
    ...(capabilities.edit && { not: { required: ['inputImagePaths', 'inputImages'] } }),
    properties: {
      prompt: {
        type: 'string',
        minLength: PROMPT_MIN_LENGTH,
        maxLength: PROMPT_MAX_LENGTH,
        description: 'The complete prompt. Preserve any text that should appear in the image.',
      },
      fileName: {
        type: 'string',
        description: 'File name. A .png, .jpg, or .jpeg suffix selects a format.',
      },
      ...(capabilities.edit && {
        inputImagePaths: {
          type: 'array',
          items: { type: 'string', minLength: 1 },
          minItems: 1,
          maxItems: capabilities.edit.maxReferences,
          description:
            'Absolute reference image paths in prompt order. Use one reference input field.',
        },
        inputImages: {
          type: 'array',
          minItems: 1,
          maxItems: capabilities.edit.maxReferences,
          description: 'Inline reference images in prompt order. Use one reference input field.',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['mimeType', 'data'],
            properties: {
              mimeType: { type: 'string', enum: capabilities.edit.referenceMimeTypes },
              data: {
                type: 'string',
                minLength: 4,
                description: 'Standard padded Base64 image bytes.',
              },
            },
          },
        },
      }),
      ...((sizes.length > 0 || allowsPixels) && { imageSize }),
      ...(ratios.length > 0 && { aspectRatio: { type: 'string', enum: ratios } }),
      ...(formats.length > 0 && { outputFormat: { type: 'string', enum: formats } }),
      ...(operations.some((item) => item.transparentBackground) && {
        transparentBackground: { type: 'boolean', description: 'Request a transparent PNG.' },
      }),
      ...(operations.some((item) => item.googleSearch) && { useGoogleSearch: { type: 'boolean' } }),
    },
  }
}

function rejectUnlistedField(
  field: string,
  capabilities: ModelCapabilities,
  nativeVariables: ImageProvider['nativeVariables']
): PublicImageError {
  if (field === 'quality') {
    const hasQuality = Object.entries(capabilities.nativeOptions).some(
      ([key, option]) => key === 'quality' && option.values.length > 0
    )
    const setting = hasQuality
      ? Object.entries(nativeVariables).find(([, option]) => option === 'quality')?.[0]
      : undefined
    return new PublicImageError(
      'INVALID_INPUT',
      'The quality tool argument has been retired.',
      setting
        ? `Configure the native option in ${setting} and restart the MCP server.`
        : 'Remove quality from the tool arguments. This model has no native image quality setting.'
    )
  }
  const migration = FIELD_MIGRATIONS.get(field)
  return new PublicImageError(
    'INVALID_INPUT',
    migration ? `The ${field} tool argument has been retired.` : 'Unknown generate_image argument.',
    migration ?? 'Use the supported arguments returned by tools/list.'
  )
}

function validateReferencePaths(value: unknown, maximum: number): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= maximum &&
    value.every(
      (entry: unknown) =>
        typeof entry === 'string' &&
        !entry.includes('\0') &&
        isAbsolute(entry) &&
        Buffer.byteLength(entry, 'utf8') <= MAX_REFERENCE_PATH_BYTES
    )
  )
}

function readInlineImages(
  value: unknown,
  edit: ModelCapabilities['edit']
): InlineImageReference[] | undefined {
  if (value === undefined) {
    return undefined
  }
  if (!edit || !Array.isArray(value) || value.length === 0 || value.length > edit.maxReferences) {
    throw new PublicImageError(
      'INVALID_INPUT',
      'Invalid inputImages.',
      'Use a non-empty array of inline images within the model limits.'
    )
  }
  return value.map((item: unknown, index: number) => {
    const mimeType = edit.referenceMimeTypes.find(
      (mime) => isPlainObject(item) && item['mimeType'] === mime
    )
    if (
      mimeType &&
      isPlainObject(item) &&
      Object.keys(item).length === 2 &&
      typeof item['data'] === 'string'
    ) {
      return { mimeType, data: item['data'] }
    }
    throw new PublicImageError(
      'INVALID_INPUT',
      'Invalid inline reference image.',
      'Provide only a supported mimeType and a Base64 data string.',
      { inputIndex: index + 1 }
    )
  })
}

function validateOperationOptions(
  input: Record<string, unknown>,
  rules: NonNullable<ModelCapabilities['generate']>,
  fileName: string | undefined
): GenerateImageRequest['outputFormat'] {
  const imageSize = readOptionalString(input, 'imageSize')
  const aspectRatio = readOptionalString(input, 'aspectRatio')
  const outputFormat = input['outputFormat']
  if (outputFormat !== undefined && !isImageOutputFormat(outputFormat)) {
    throw new PublicImageError('INVALID_INPUT', 'Invalid outputFormat.', 'Use png or jpeg.')
  }
  const fileMime = fileName && getMimeTypeFromExtension(extname(fileName))
  if (fileMime && outputFormat && fileMime !== getMimeTypeForOutputFormat(outputFormat)) {
    throw new PublicImageError(
      'INVALID_INPUT',
      'outputFormat conflicts with the fileName extension.',
      'Use the same format for outputFormat and the fileName extension.'
    )
  }
  const format = outputFormat ?? resolvePreferredOutputFormat(fileName)
  const unsupportedOptions = [
    imageSize !== undefined &&
      !rules.imageSizes.includes(imageSize) &&
      !(rules.allowsPixelSize && PIXEL_SIZE_PATTERN.test(imageSize)) &&
      'imageSize',
    aspectRatio !== undefined && !rules.aspectRatios.includes(aspectRatio) && 'aspectRatio',
    format && !rules.outputFormats.includes(format) && 'outputFormat',
    input['transparentBackground'] !== undefined &&
      !rules.transparentBackground &&
      'transparentBackground',
    input['useGoogleSearch'] !== undefined && !rules.googleSearch && 'useGoogleSearch',
  ].filter(Boolean)
  if (unsupportedOptions.length) {
    throw new PublicImageError(
      'UNSUPPORTED_OPTION',
      `Unsupported options: ${unsupportedOptions.join(', ')}.`,
      'Select an option supported by the configured model and operation.'
    )
  }
  if (input['transparentBackground'] === true && format === 'jpeg') {
    throw new PublicImageError(
      'UNSUPPORTED_OPTION',
      'Transparent background requires PNG output.',
      'Select png and use a .png file name or omit the extension.'
    )
  }
  return format
}

function validateBoundFields(
  input: Record<string, unknown>,
  capabilities: ModelCapabilities,
  nativeVariables: ImageProvider['nativeVariables']
): void {
  const { properties = {} } = createGenerateImageSchema(capabilities)
  for (const [field, value] of Object.entries(input)) {
    if (!Object.hasOwn(properties, field)) {
      if (
        field === 'inputImagePaths' ||
        field === 'inputImages' ||
        field === 'useGoogleSearch' ||
        field === 'transparentBackground' ||
        field === 'outputFormat' ||
        field === 'imageSize' ||
        field === 'aspectRatio'
      ) {
        throw new PublicImageError(
          'UNSUPPORTED_OPTION',
          `The ${field} option is unavailable.`,
          'Omit this option.'
        )
      }
      throw rejectUnlistedField(field, capabilities, nativeVariables)
    }
    const rule = properties[field]
    const type = rule && 'type' in rule ? rule.type : undefined
    if (
      (type === 'array' && !Array.isArray(value)) ||
      (type !== 'array' && typeof value !== type)
    ) {
      throw new PublicImageError(
        'INVALID_INPUT',
        `Invalid type for ${field}.`,
        'Use the type declared by tools/list.'
      )
    }
  }
}

function readReferenceFields(
  input: Record<string, unknown>,
  edit: ModelCapabilities['edit']
): Pick<GenerateImageRequest, 'inputImagePaths' | 'inputImages'> {
  const paths = input['inputImagePaths']
  const images = readInlineImages(input['inputImages'], edit)
  if (paths === undefined) {
    return images === undefined ? {} : { inputImages: images }
  }
  if (images !== undefined) {
    throw new PublicImageError(
      'INVALID_INPUT',
      'Reference input fields are mutually exclusive.',
      'Use either inputImagePaths or inputImages.'
    )
  }
  if (!validateReferencePaths(paths, edit?.maxReferences ?? 0)) {
    throw new PublicImageError(
      'INVALID_INPUT',
      'Invalid inputImagePaths.',
      'Use a non-empty array of absolute image paths within the model limits.'
    )
  }
  return { inputImagePaths: paths }
}

function readBoundRequest(
  input: unknown,
  capabilities: ModelCapabilities,
  nativeVariables: ImageProvider['nativeVariables']
): ValidatedImageRequest {
  if (!isPlainObject(input)) {
    throw new PublicImageError(
      'INVALID_INPUT',
      'Tool arguments must be an object.',
      'Provide a prompt.'
    )
  }
  validateBoundFields(input, capabilities, nativeVariables)
  const prompt = validatePrompt(input['prompt'])
  if (!prompt.success) {
    throw new PublicImageError('INVALID_INPUT', prompt.error.message, prompt.error.suggestion)
  }
  const references = readReferenceFields(input, capabilities.edit)
  const operation = references.inputImagePaths || references.inputImages ? 'edit' : 'generate'
  const rules = capabilities[operation]
  if (!rules) {
    throw new PublicImageError(
      'UNSUPPORTED_OPTION',
      'This operation is unavailable.',
      'Use a model that supports the requested operation.'
    )
  }
  const name = readOptionalString(input, 'fileName')
  const fileName = name ? new SecurityManager().sanitizeFilename(name) : undefined
  const outputFormat = validateOperationOptions(input, rules, fileName)
  const imageSize = readOptionalString(input, 'imageSize')
  const aspectRatio = readOptionalString(input, 'aspectRatio')
  const transparentBackground = readOptionalBoolean(input, 'transparentBackground')
  const useGoogleSearch = readOptionalBoolean(input, 'useGoogleSearch')
  return {
    operation,
    request: {
      prompt: prompt.data,
      ...(fileName !== undefined && { fileName }),
      ...references,
      ...(imageSize !== undefined && { imageSize }),
      ...(aspectRatio !== undefined && { aspectRatio }),
      ...(outputFormat !== undefined && { outputFormat }),
      ...(transparentBackground !== undefined && { transparentBackground }),
      ...(useGoogleSearch !== undefined && { useGoogleSearch }),
    },
  }
}

/** @public Validate the public contract without accessing files or the provider. */
export function validateGenerateImageRequest(
  input: unknown,
  capabilities: ModelCapabilities,
  nativeVariables: ImageProvider['nativeVariables']
): Result<ValidatedImageRequest, PublicImageError> {
  try {
    return Ok(readBoundRequest(input, capabilities, nativeVariables))
  } catch (error) {
    if (error instanceof PublicImageError) {
      return Err(error)
    }
    throw error
  }
}
