import { existsSync } from 'node:fs'
import { extname, isAbsolute } from 'node:path'
import type { ListToolsResult } from '@modelcontextprotocol/sdk/types.js'
import type { ModelCapabilities } from '../api/imageClient.js'
import { MAX_INPUT_IMAGES } from '../types/image.js'
import type {
  AspectRatio,
  GenerateImageParams,
  GenerateImageRequest,
  ImageCategory,
  ImageProvider,
  ImageQuality,
  ImageSize,
} from '../types/mcp.js'
import {
  ASPECT_RATIO_VALUES,
  IMAGE_CATEGORY_VALUES,
  IMAGE_PROVIDER_VALUES,
  IMAGE_QUALITY_VALUES,
  IMAGE_SIZE_VALUES,
} from '../types/mcp.js'
import type { Result } from '../types/result.js'
import { Err, Ok } from '../types/result.js'
import { InputValidationError, PublicImageError } from '../utils/errors.js'
import { resolvePreferredOutputFormat, SUPPORTED_EXTENSIONS } from '../utils/mimeUtils.js'
import { SecurityManager } from '../utils/security.js'

const PROMPT_MIN_LENGTH = 1
const PROMPT_MAX_LENGTH = 4000
const SUPPORTED_ASPECT_RATIOS = ASPECT_RATIO_VALUES
const SUPPORTED_QUALITY_VALUES = IMAGE_QUALITY_VALUES
const SUPPORTED_PROVIDER_VALUES = IMAGE_PROVIDER_VALUES

export function validatePrompt(prompt: unknown): Result<string, InputValidationError> {
  if (typeof prompt !== 'string') {
    return Err(
      new InputValidationError(
        'Prompt must be a non-empty string',
        'Please provide a descriptive prompt for image generation.'
      )
    )
  }
  if (prompt.length < PROMPT_MIN_LENGTH || prompt.length > PROMPT_MAX_LENGTH) {
    return Err(
      new InputValidationError(
        `Prompt must be between ${PROMPT_MIN_LENGTH} and ${PROMPT_MAX_LENGTH} characters. Current length: ${prompt.length}`,
        prompt.length === 0
          ? 'Please provide a descriptive prompt for image generation.'
          : `Please shorten your prompt by ${prompt.length - PROMPT_MAX_LENGTH} characters.`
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

function validateImagePath(imagePath: string): Result<string, InputValidationError> {
  if (!isAbsolute(imagePath)) {
    return Err(
      new InputValidationError(
        'Input image path must be absolute',
        'Provide an absolute path for every input image'
      )
    )
  }

  if (!existsSync(imagePath)) {
    return Err(
      new InputValidationError(
        `Input image file not found: ${imagePath}`,
        'Please provide a valid absolute path to an existing image file'
      )
    )
  }

  const ext = extname(imagePath).toLowerCase()
  if (!SUPPORTED_EXTENSIONS.includes(ext)) {
    return Err(
      new InputValidationError(
        `Unsupported image format: ${ext}. Supported formats: ${SUPPORTED_EXTENSIONS.join(', ')}`,
        `Please provide an image with one of these extensions: ${SUPPORTED_EXTENSIONS.join(', ')}`
      )
    )
  }

  return Ok(imagePath)
}

function validateImagePaths(value: unknown): Result<string[] | undefined, InputValidationError> {
  if (value === undefined) {
    return Ok(undefined)
  }
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_INPUT_IMAGES.openai) {
    return Err(
      new InputValidationError(
        `inputImagePaths must be an array of 1 to ${MAX_INPUT_IMAGES.openai} image paths`,
        'Omit inputImagePaths for text-only generation, or provide a non-empty array'
      )
    )
  }
  const paths: string[] = []
  for (const [index, imagePath] of value.entries()) {
    if (typeof imagePath !== 'string' || imagePath.trim().length === 0) {
      return Err(
        new InputValidationError(
          `Input image ${index + 1}: path must be a non-empty string`,
          'Provide an absolute image file path for every array element'
        )
      )
    }
    const result = validateImagePath(imagePath)
    if (!result.success) {
      result.error.message = `Input image ${index + 1}: ${result.error.message}`
      return Err(result.error)
    }
    paths.push(result.data)
  }
  return Ok(paths)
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

/** Fields whose only shared requirement is being a string when present. */
const OPTIONAL_STRING_FIELDS = [
  'fileName',
  'purpose',
  'category',
  'aspectRatio',
  'imageSize',
  'quality',
  'provider',
] as const

/** Flags whose only shared requirement is being a boolean when present. */
const OPTIONAL_BOOLEAN_FIELDS = [
  {
    name: 'blendImages',
    suggestion:
      'Use true or false for blendImages parameter to enable/disable multi-image blending',
  },
  {
    name: 'maintainCharacterConsistency',
    suggestion:
      'Use true or false for maintainCharacterConsistency parameter to enable/disable character consistency',
  },
  {
    name: 'useWorldKnowledge',
    suggestion:
      'Use true or false for useWorldKnowledge parameter to enable/disable world knowledge integration',
  },
  {
    name: 'useGoogleSearch',
    suggestion:
      'Use true or false for useGoogleSearch parameter to enable/disable Google Search grounding',
  },
  {
    name: 'transparentBackground',
    suggestion: 'Use true or false for transparentBackground parameter',
  },
] as const

function checkOptionalStringFields(
  input: Record<string, unknown>
): InputValidationError | undefined {
  for (const field of OPTIONAL_STRING_FIELDS) {
    const value = input[field]
    if (value !== undefined && typeof value !== 'string') {
      return new InputValidationError(
        `${field} must be a string`,
        `Provide a string for ${field} or omit it`
      )
    }
  }
  return undefined
}

function checkOptionalBooleanFields(
  input: Record<string, unknown>
): InputValidationError | undefined {
  for (const { name, suggestion } of OPTIONAL_BOOLEAN_FIELDS) {
    const value = input[name]
    if (value !== undefined && typeof value !== 'boolean') {
      return new InputValidationError(`${name} must be a boolean value`, suggestion)
    }
  }
  return undefined
}

function isMemberOf<T extends string>(values: readonly T[], value: string): value is T {
  return values.some((candidate) => candidate === value)
}

interface EnumFields {
  aspectRatio?: AspectRatio
  imageSize?: ImageSize
  quality?: ImageQuality
  provider?: ImageProvider
  category?: ImageCategory
}

/**
 * Validate the enum-valued fields. Each keeps its own message; only the
 * membership check is shared.
 */
function validateEnumFields(
  input: Record<string, unknown>
): Result<EnumFields, InputValidationError> {
  const fields: EnumFields = {}

  const imageSize = readOptionalString(input, 'imageSize')
  if (imageSize !== undefined) {
    if (!isMemberOf(IMAGE_SIZE_VALUES, imageSize)) {
      return Err(
        new InputValidationError(
          `Invalid image size: ${imageSize}`,
          `Use one of: ${IMAGE_SIZE_VALUES.join(', ')}`
        )
      )
    }
    fields.imageSize = imageSize
  }

  const aspectRatio = readOptionalString(input, 'aspectRatio')
  if (aspectRatio !== undefined) {
    if (!isMemberOf(SUPPORTED_ASPECT_RATIOS, aspectRatio)) {
      return Err(
        new InputValidationError(
          `Invalid aspect ratio: ${aspectRatio}. Supported values: ${SUPPORTED_ASPECT_RATIOS.join(', ')}`,
          `Please use one of the supported aspect ratios: ${SUPPORTED_ASPECT_RATIOS.join(', ')}`
        )
      )
    }
    fields.aspectRatio = aspectRatio
  }

  const quality = readOptionalString(input, 'quality')
  if (quality !== undefined) {
    if (!isMemberOf(SUPPORTED_QUALITY_VALUES, quality)) {
      return Err(
        new InputValidationError(
          `Invalid quality value: "${quality}". Supported values: ${SUPPORTED_QUALITY_VALUES.join(', ')}`,
          `Please use one of the supported quality values: ${SUPPORTED_QUALITY_VALUES.join(', ')}`
        )
      )
    }
    fields.quality = quality
  }

  const provider = readOptionalString(input, 'provider')
  if (provider !== undefined) {
    if (!isMemberOf(SUPPORTED_PROVIDER_VALUES, provider)) {
      return Err(
        new InputValidationError(
          `Invalid provider value: "${provider}". Supported values: ${SUPPORTED_PROVIDER_VALUES.join(', ')}`,
          `Please use one of the supported providers: ${SUPPORTED_PROVIDER_VALUES.join(', ')}`
        )
      )
    }
    fields.provider = provider
  }

  const category = readOptionalString(input, 'category')
  if (category !== undefined) {
    if (!isMemberOf(IMAGE_CATEGORY_VALUES, category)) {
      return Err(
        new InputValidationError(
          `Invalid category value: "${category}". Supported values: ${IMAGE_CATEGORY_VALUES.join(', ')}`,
          `Use one of the supported categories, or omit category: ${IMAGE_CATEGORY_VALUES.join(', ')}`
        )
      )
    }
    fields.category = category
  }

  return Ok(fields)
}

function assignOptional<T extends object, K extends keyof T>(
  target: T,
  key: K,
  value: T[K] | undefined
): void {
  if (value !== undefined) {
    target[key] = value
  }
}

export function validateGenerateImageParams(
  input: unknown
): Result<GenerateImageParams, InputValidationError> {
  if (!isPlainObject(input)) {
    return Err(
      new InputValidationError(
        'Tool arguments must be an object',
        'Provide an object containing a prompt and optional image parameters'
      )
    )
  }

  for (const retiredField of ['inputImagePath', 'inputImage', 'inputImageMimeType']) {
    if (input[retiredField] !== undefined) {
      return Err(
        new InputValidationError(
          `${retiredField} is not supported; use inputImagePaths`,
          'Provide inputImagePaths as an array of absolute image file paths'
        )
      )
    }
  }

  const stringFieldError = checkOptionalStringFields(input)
  if (stringFieldError) {
    return Err(stringFieldError)
  }

  const promptResult = validatePrompt(input['prompt'])
  if (!promptResult.success) {
    return Err(promptResult.error)
  }

  const imagePathsResult = validateImagePaths(input['inputImagePaths'])
  if (!imagePathsResult.success) {
    return Err(imagePathsResult.error)
  }

  const booleanFieldError = checkOptionalBooleanFields(input)
  if (booleanFieldError) {
    return Err(booleanFieldError)
  }

  const enumFieldsResult = validateEnumFields(input)
  if (!enumFieldsResult.success) {
    return Err(enumFieldsResult.error)
  }

  const params: GenerateImageParams = { prompt: promptResult.data, ...enumFieldsResult.data }
  assignOptional(params, 'fileName', readOptionalString(input, 'fileName'))
  assignOptional(params, 'inputImagePaths', imagePathsResult.data)
  assignOptional(params, 'purpose', readOptionalString(input, 'purpose'))
  for (const { name } of OPTIONAL_BOOLEAN_FIELDS) {
    assignOptional(params, name, readOptionalBoolean(input, name))
  }

  return Ok(params)
}

type GenerateImageSchema = ListToolsResult['tools'][number]['inputSchema']

interface ValidatedImageRequest {
  readonly operation: 'generate' | 'edit'
  readonly request: GenerateImageRequest
}

const MAX_REFERENCE_PATH_BYTES = 4096
const PIXEL_SIZE_PATTERN = /^[1-9][0-9]*x[1-9][0-9]*$/u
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
          description: 'Absolute reference image paths in prompt order. Omit for text-to-image.',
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

function rejectUnlistedField(field: string, nativeVariables: readonly string[]): PublicImageError {
  if (field === 'quality') {
    const setting = nativeVariables.length
      ? nativeVariables.join(' or ')
      : 'the selected provider settings'
    return new PublicImageError(
      'INVALID_INPUT',
      'The quality tool argument has been retired.',
      `Configure the native option in ${setting} and restart the MCP server.`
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

function validateOperationOptions(
  input: Record<string, unknown>,
  rules: NonNullable<ModelCapabilities['generate']>,
  fileName: string | undefined
): GenerateImageRequest['outputFormat'] {
  const imageSize = readOptionalString(input, 'imageSize')
  const aspectRatio = readOptionalString(input, 'aspectRatio')
  const outputFormat = input['outputFormat']
  const fileFormat = resolvePreferredOutputFormat(fileName)
  if (outputFormat !== undefined && outputFormat !== 'png' && outputFormat !== 'jpeg') {
    throw new PublicImageError('INVALID_INPUT', 'Invalid outputFormat.', 'Use png or jpeg.')
  }
  if (fileFormat && outputFormat && fileFormat !== outputFormat) {
    throw new PublicImageError(
      'INVALID_INPUT',
      'outputFormat conflicts with the fileName extension.',
      'Use the same format for outputFormat and the fileName extension.'
    )
  }
  const format = outputFormat ?? fileFormat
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
  nativeVariables: readonly string[]
): void {
  const { properties = {} } = createGenerateImageSchema(capabilities)
  for (const [field, value] of Object.entries(input)) {
    if (!Object.hasOwn(properties, field)) {
      if (
        field === 'inputImagePaths' ||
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
      throw rejectUnlistedField(field, nativeVariables)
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

function readBoundRequest(
  input: unknown,
  capabilities: ModelCapabilities,
  nativeVariables: readonly string[]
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
  const paths = input['inputImagePaths']
  const operation = paths === undefined ? 'generate' : 'edit'
  const rules = capabilities[operation]
  if (!rules) {
    throw new PublicImageError(
      'UNSUPPORTED_OPTION',
      'This operation is unavailable.',
      'Use a model that supports the requested operation.'
    )
  }
  if (
    paths !== undefined &&
    !validateReferencePaths(paths, capabilities.edit?.maxReferences ?? 0)
  ) {
    throw new PublicImageError(
      'INVALID_INPUT',
      'Invalid inputImagePaths.',
      'Use a non-empty array of absolute image paths within the model limits.'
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
      ...(paths !== undefined && { inputImagePaths: paths }),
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
  nativeVariables: readonly string[]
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
