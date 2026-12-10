import { PIXEL_SIZE_PATTERN, validateGenerateImageRequest } from '../../business/inputValidator.js'
import type { InstanceConfig, NormalizedImage } from '../../types/image.js'
import type { GenerateImageRequest } from '../../types/mcp.js'
import type { Result } from '../../types/result.js'
import { Err, Ok } from '../../types/result.js'
import { ConfigError, PublicImageError } from '../../utils/errors.js'
import {
  classifyImageStatus,
  extractStatusCode,
  UpstreamImageError,
} from '../errorClassification.js'
import type { ImageJobPreflight, ImageProvider, ModelCapabilities } from '../imageClient.js'

const OPTIMIZE_MODES = ['standard', 'fast'] as const
const STANDARD_ONLY = ['standard'] as const
const JPEG_ONLY = ['jpeg'] as const
const JPEG_MIME_ONLY = ['image/jpeg'] as const
const MIN_PIXELS = 921_600
const MAX_PIXELS = 4_624_220

interface SeedreamCapabilityOptions {
  readonly imageSizes: readonly string[]
  readonly aspectRatios: readonly string[]
  readonly outputFormats: readonly ('png' | 'jpeg')[]
  readonly responseMimeTypes: readonly ('image/png' | 'image/jpeg')[]
  readonly allowsPixelSize?: boolean
  readonly optimizeModes: readonly string[]
}

function seedreamCapabilities(options: SeedreamCapabilityOptions): ModelCapabilities {
  const imageOptions = {
    imageSizes: options.imageSizes,
    ...(options.allowsPixelSize && { allowsPixelSize: true }),
    aspectRatios: options.aspectRatios,
    outputFormats: options.outputFormats,
    responseMimeTypes: options.responseMimeTypes,
    transparentBackground: false,
    googleSearch: false,
  }
  return {
    generate: imageOptions,
    edit: {
      ...imageOptions,
      transparentBackground: options.outputFormats.includes('png'),
      maxReferences: 10,
      referenceMimeTypes: ['image/png', 'image/jpeg'],
    },
    nativeOptions: {
      optimizePromptMode: { values: options.optimizeModes, defaultValue: 'standard' },
    },
  }
}

const STANDARD_RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '9:16', '16:9'] as const

// 5.0 Pro is the original tier; 5.0 Flash shares its sizes but only standard optimization.
const capabilities = seedreamCapabilities({
  imageSizes: ['1K', '1.5K', '2K'],
  aspectRatios: STANDARD_RATIOS,
  outputFormats: ['png', 'jpeg'],
  responseMimeTypes: ['image/png', 'image/jpeg'],
  allowsPixelSize: true,
  optimizeModes: OPTIMIZE_MODES,
})
const capabilitiesFlash50 = seedreamCapabilities({
  imageSizes: ['1K', '1.5K', '2K'],
  aspectRatios: STANDARD_RATIOS,
  outputFormats: ['png', 'jpeg'],
  responseMimeTypes: ['image/png', 'image/jpeg'],
  optimizeModes: STANDARD_ONLY,
})
const capabilitiesLite50 = seedreamCapabilities({
  imageSizes: ['2K', '3K', '4K'],
  aspectRatios: STANDARD_RATIOS,
  outputFormats: ['png', 'jpeg'],
  responseMimeTypes: ['image/png', 'image/jpeg'],
  optimizeModes: STANDARD_ONLY,
})
const capabilities45 = seedreamCapabilities({
  imageSizes: ['2K', '4K'],
  aspectRatios: STANDARD_RATIOS,
  outputFormats: JPEG_ONLY,
  responseMimeTypes: JPEG_MIME_ONLY,
  optimizeModes: STANDARD_ONLY,
})
const capabilities40 = seedreamCapabilities({
  imageSizes: ['1K', '2K', '4K'],
  aspectRatios: STANDARD_RATIOS,
  outputFormats: JPEG_ONLY,
  responseMimeTypes: JPEG_MIME_ONLY,
  optimizeModes: OPTIMIZE_MODES,
})

function validatePixelSize(size: string): boolean {
  const [width, height] = size.split('x').map(Number)
  if (!width || !height) {
    return false
  }
  const ratio = Math.max(width, height) / Math.min(width, height)
  return width * height >= MIN_PIXELS && width * height <= MAX_PIXELS && ratio <= 16
}

function pixelRatioMatches(size: string, ratio: string): boolean {
  const [width = 0, height = 0] = size.split('x').map(Number)
  const [across = 0, down = 0] = ratio.split(':').map(Number)
  return width * down === height * across
}

function seedreamOptionsError(
  request: GenerateImageRequest,
  pixelSize: string | undefined,
  references: ImageJobPreflight['references']
): PublicImageError | undefined {
  if (pixelSize && !validatePixelSize(pixelSize)) {
    return new PublicImageError(
      'INVALID_INPUT',
      'The requested pixel size is outside the model limits.',
      'Use 1K, 1.5K, 2K, or a supported pixel size.'
    )
  }
  if (pixelSize && request.aspectRatio && !pixelRatioMatches(pixelSize, request.aspectRatio)) {
    return new PublicImageError(
      'INVALID_INPUT',
      'The exact pixel dimensions conflict with aspectRatio.',
      'Use matching dimensions and ratio, or omit aspectRatio.'
    )
  }
  if (
    request.transparentBackground &&
    (references.length !== 1 || references[0]?.mimeType !== 'image/png')
  ) {
    return new PublicImageError(
      'INVALID_INPUT',
      'Transparent Seedream editing requires one PNG reference.',
      'Provide a single PNG with an alpha channel.'
    )
  }
  return undefined
}

function classifySeedreamError(error: unknown): Error {
  if (error instanceof UpstreamImageError || error instanceof PublicImageError) {
    return error
  }
  if (error instanceof Error && error.cause instanceof UpstreamImageError) {
    return error.cause
  }
  const status = extractStatusCode(error)
  if (status === undefined) {
    return new PublicImageError(
      'UPSTREAM_RESPONSE',
      'The Seedream response could not be interpreted.',
      'Retry with a supported prompt and endpoint.'
    )
  }
  if (status === 401 || status === 403) {
    return new PublicImageError(
      'UPSTREAM_AUTH',
      'The Seedream endpoint refused access.',
      'Check IMAGE_API_KEY and model access.'
    )
  }
  if (status === 429) {
    return new PublicImageError(
      'UPSTREAM_RATE_LIMIT',
      'The Seedream endpoint rate limited the request.',
      'Wait and retry.'
    )
  }
  return classifyImageStatus(status)
}

export const seedreamImageProvider: ImageProvider = {
  id: 'seedream',
  defaultBaseUrl: 'https://ark.ap-southeast.bytepluses.com/api/v3',
  models: new Map([
    ['dola-seedream-5-0-pro-260628', capabilities],
    ['doubao-seedream-5-0-flash-260915', capabilitiesFlash50],
    ['doubao-seedream-5-0-260128', capabilitiesLite50],
    ['doubao-seedream-4-5-251128', capabilities45],
    ['doubao-seedream-4-0-250828', capabilities40],
  ]),
  nativeVariables: { SEEDREAM_OPTIMIZE_PROMPT_MODE: 'optimizePromptMode' },
  validateConfig(config: InstanceConfig): Result<void, ConfigError> {
    if (/[/\\?#\s]/u.test(config.model)) {
      return Err(
        new ConfigError(
          'Invalid IMAGE_MODEL',
          'Use a model or deployment identifier without URL delimiters or whitespace.'
        )
      )
    }
    return Ok(undefined)
  },
  preflight(
    config: InstanceConfig,
    boundCapabilities: ModelCapabilities,
    input: ImageJobPreflight
  ): Result<Readonly<Record<string, unknown>>, Error> {
    const validated = validateGenerateImageRequest(
      input.request,
      boundCapabilities,
      Object.keys(this.nativeVariables)
    )
    if (!validated.success) {
      return validated
    }
    if (
      validated.data.operation !== input.operation ||
      (validated.data.request.inputImagePaths?.length ?? 0) !== input.references.length
    ) {
      return Err(
        new PublicImageError(
          'INVALID_INPUT',
          'Reference metadata does not match the operation.',
          'Check the ordered reference images.'
        )
      )
    }
    const request = validated.data.request
    const pixelSize =
      request.imageSize && PIXEL_SIZE_PATTERN.test(request.imageSize)
        ? request.imageSize
        : undefined
    const optionsError = seedreamOptionsError(request, pixelSize, input.references)
    if (optionsError) {
      return Err(optionsError)
    }
    return Ok({
      model: config.model,
      optimizePromptMode: config.nativeOptions['optimizePromptMode'],
      ...(request.imageSize && { size: request.imageSize }),
      ...(!pixelSize && request.aspectRatio && { aspectRatio: request.aspectRatio }),
      ...(request.outputFormat && { outputFormat: request.outputFormat }),
      ...(request.transparentBackground && { transparentBackground: true }),
    })
  },
  async loadTransport(): Promise<
    (job: import('../imageClient.js').ResolvedImageJob) => Promise<NormalizedImage>
  > {
    const { executeSeedreamImage } = await import('./seedreamImageClient.js')
    return executeSeedreamImage
  },
  classifyError: classifySeedreamError,
}
