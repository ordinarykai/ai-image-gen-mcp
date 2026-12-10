import { validateGenerateImageRequest } from '../../business/inputValidator.js'
import type { InstanceConfig, NormalizedImage } from '../../types/image.js'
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
const PIXEL_SIZE = /^[1-9][0-9]*x[1-9][0-9]*$/u
const MIN_PIXELS = 921_600
const MAX_PIXELS = 4_624_220

const imageOptions = {
  imageSizes: ['1K', '1.5K', '2K'],
  allowsPixelSize: true,
  aspectRatios: ['1:1', '2:3', '3:2', '3:4', '4:3', '9:16', '16:9'],
  outputFormats: ['png', 'jpeg'],
  responseMimeTypes: ['image/png', 'image/jpeg'],
  transparentBackground: true,
  googleSearch: false,
} as const

const capabilities: ModelCapabilities = {
  generate: imageOptions,
  edit: {
    ...imageOptions,
    maxReferences: 10,
    referenceMimeTypes: ['image/png', 'image/jpeg'],
  },
  nativeOptions: {
    optimizePromptMode: { values: OPTIMIZE_MODES, defaultValue: 'standard' },
  },
}

function validatePixelSize(size: string): boolean {
  if (!PIXEL_SIZE.test(size)) {
    return false
  }
  const [width, height] = size.split('x').map(Number)
  if (!width || !height) {
    return false
  }
  const ratio = Math.max(width, height) / Math.min(width, height)
  return width * height >= MIN_PIXELS && width * height <= MAX_PIXELS && ratio <= 16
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
  models: new Map([['dola-seedream-5-0-pro-260628', capabilities]]),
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
      (validated.data.request.inputImagePaths?.length ?? 0) !== input.referenceByteLengths.length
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
    if (
      request.imageSize &&
      PIXEL_SIZE.test(request.imageSize) &&
      !validatePixelSize(request.imageSize)
    ) {
      return Err(
        new PublicImageError(
          'INVALID_INPUT',
          'The requested pixel size is outside the model limits.',
          'Use 1K, 1.5K, 2K, or a supported pixel size.'
        )
      )
    }
    return Ok({
      model: config.model,
      optimizePromptMode: config.nativeOptions['optimizePromptMode'],
      ...(request.imageSize && { size: request.imageSize }),
      ...(request.aspectRatio && { aspectRatio: request.aspectRatio }),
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
