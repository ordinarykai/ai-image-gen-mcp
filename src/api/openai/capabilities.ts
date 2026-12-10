import { validateGenerateImageRequest } from '../../business/inputValidator.js'
import type { InstanceConfig, NormalizedImage } from '../../types/image.js'
import type { GenerateImageRequest } from '../../types/mcp.js'
import type { Result } from '../../types/result.js'
import { Err, Ok } from '../../types/result.js'
import { ConfigError, PublicImageError } from '../../utils/errors.js'
import { getMimeTypeForOutputFormat } from '../../utils/mimeUtils.js'
import {
  classifyImageStatus,
  extractStatusCode,
  UpstreamImageError,
} from '../errorClassification.js'
import type { ImageJobPreflight, ImageProvider, ModelCapabilities } from '../imageClient.js'
import { OPENAI_NATIVE_QUALITY } from './quality.js'

const OPENAI_DIMENSIONS = {
  alignment: 16,
  maxEdge: 3840,
  maxPixels: 8_294_400,
  minPixels: 655_360,
  defaultSquareEdge: 1024,
  defaultLongEdge: 1536,
  mediumEdge: 2048,
} as const
const outputFormats = ['png', 'jpeg'] as const
const imageOptions = {
  aspectRatios: ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'],
  outputFormats,
  responseMimeTypes: outputFormats.map(getMimeTypeForOutputFormat),
  transparentBackground: true,
  googleSearch: false,
} as const

function openAICapabilities(imageSizes: readonly string[]): ModelCapabilities {
  const options = { ...imageOptions, imageSizes }
  return {
    generate: options,
    edit: {
      ...options,
      maxReferences: 16,
      referenceMimeTypes: ['image/png', 'image/jpeg', 'image/webp'],
    },
    nativeOptions: { quality: { values: OPENAI_NATIVE_QUALITY, defaultValue: 'auto' } },
  }
}

// GPT-Image-2.6 supports 4K; on GPT-Image-2.5 resolutions above 2560x1440 are experimental.
const capabilities = openAICapabilities(['1K', '2K', '4K'])
const capabilities25 = openAICapabilities(['1K', '2K'])

function resolveSize(request: GenerateImageRequest): string {
  const [width = 1, height = 1] = (request.aspectRatio ?? '1:1').split(':').map(Number)
  const ratio = Math.max(width, height) / Math.min(width, height)
  const defaultEdge =
    ratio === 1 ? OPENAI_DIMENSIONS.defaultSquareEdge : OPENAI_DIMENSIONS.defaultLongEdge
  const requested =
    new Map([
      ['1K', defaultEdge],
      ['2K', OPENAI_DIMENSIONS.mediumEdge],
      ['4K', OPENAI_DIMENSIONS.maxEdge],
    ]).get(request.imageSize ?? '1K') ?? defaultEdge
  const { alignment, maxPixels } = OPENAI_DIMENSIONS
  const long = Math.floor(Math.min(requested, Math.sqrt(maxPixels * ratio)) / alignment) * alignment
  const short = Math.floor(long / ratio / alignment) * alignment
  return width >= height ? `${long}x${short}` : `${short}x${long}`
}

function classifyOpenAIError(error: unknown): Error {
  if (error instanceof UpstreamImageError || error instanceof PublicImageError) {
    return error
  }
  // The SDK wraps fetch failures. Recover only our classified transport errors.
  if (error instanceof Error && error.cause instanceof UpstreamImageError) {
    return error.cause
  }
  const status = extractStatusCode(error)
  return status === undefined
    ? new UpstreamImageError('UPSTREAM_FAILURE', 'The OpenAI image request failed.')
    : classifyImageStatus(status)
}

export const openAIImageProvider: ImageProvider = {
  id: 'openai',
  defaultBaseUrl: 'https://api.openai.com/v1',
  models: new Map([
    ['gpt-image-2.6-flare', capabilities],
    ['gpt-image-2.6-sunburst', capabilities],
    ['gpt-image-2.5-flare', capabilities25],
    ['gpt-image-2.5-sunburst', capabilities25],
  ]),
  nativeVariables: { OPENAI_IMAGE_QUALITY: 'quality' },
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
    return Ok({
      model: config.model,
      quality: config.nativeOptions['quality'],
      size: resolveSize(request),
      n: 1,
      output_format: request.outputFormat ?? 'png',
      ...(request.transparentBackground && { background: 'transparent' }),
      outputFormat: request.outputFormat ?? 'png',
    })
  },
  async loadTransport(): Promise<
    (job: import('../imageClient.js').ResolvedImageJob) => Promise<NormalizedImage>
  > {
    const { executeOpenAIImage } = await import('./openaiImageClient.js')
    return executeOpenAIImage
  },
  classifyError: classifyOpenAIError,
}
