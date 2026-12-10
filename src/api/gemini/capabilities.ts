import { validateGenerateImageRequest } from '../../business/inputValidator.js'
import type { InstanceConfig, NormalizedImage } from '../../types/image.js'
import { MAX_IMAGE_SIZE, MAX_TOTAL_REFERENCE_BYTES } from '../../types/image.js'
import type { Result } from '../../types/result.js'
import { Err, Ok } from '../../types/result.js'
import { ConfigError, PublicImageError } from '../../utils/errors.js'
import { getMimeTypeForOutputFormat } from '../../utils/mimeUtils.js'
import { extractStatusCode, UpstreamImageError } from '../errorClassification.js'
import type { ImageJobPreflight, ImageProvider, ModelCapabilities } from '../imageClient.js'
import { checkGeminiBodyBudget, MAX_GEMINI_REQUEST_BODY_BYTES } from './geminiRequest.js'

const THINKING_LEVELS = ['minimal', 'medium', 'high'] as const
const STANDARD_ASPECT_RATIOS = [
  '1:1',
  '2:3',
  '3:2',
  '3:4',
  '4:3',
  '4:5',
  '5:4',
  '9:16',
  '16:9',
  '21:9',
] as const
const PANORAMIC_ASPECT_RATIOS = [
  '1:1',
  '1:4',
  '1:8',
  '2:3',
  '3:2',
  '3:4',
  '4:1',
  '4:3',
  '4:5',
  '5:4',
  '8:1',
  '9:16',
  '16:9',
  '21:9',
] as const

interface GeminiCapabilityOptions {
  readonly imageSizes: readonly string[]
  readonly aspectRatios: readonly string[]
  readonly googleSearch: boolean
  readonly thinking: boolean
}

function geminiCapabilities(options: GeminiCapabilityOptions): ModelCapabilities {
  const outputFormats = ['png', 'jpeg'] as const
  const imageOptions = {
    imageSizes: options.imageSizes,
    aspectRatios: options.aspectRatios,
    outputFormats,
    responseMimeTypes: outputFormats.map(getMimeTypeForOutputFormat),
    transparentBackground: true,
    googleSearch: options.googleSearch,
  }
  return {
    generate: imageOptions,
    edit: {
      ...imageOptions,
      maxReferences: 14,
      referenceMimeTypes: ['image/png', 'image/jpeg', 'image/webp'],
    },
    limits: {
      maxRequestBodyBytes: MAX_GEMINI_REQUEST_BODY_BYTES,
      maxReferenceBytes: MAX_IMAGE_SIZE,
      maxTotalReferenceBytes: MAX_TOTAL_REFERENCE_BYTES,
    },
    nativeOptions: options.thinking
      ? { thinkingLevel: { values: THINKING_LEVELS, defaultValue: 'medium' } }
      : {},
  }
}

// Nano Banana 3 / 3 Pro / 3.1 Flash Image / 2.1 support thinking and search;
// 2.5 Flash Image is the 1K-only model with neither capability.
const capabilities = geminiCapabilities({
  imageSizes: ['1K', '2K', '4K'],
  aspectRatios: STANDARD_ASPECT_RATIOS,
  googleSearch: true,
  thinking: true,
})
const capabilitiesFlash25 = geminiCapabilities({
  imageSizes: ['1K'],
  aspectRatios: STANDARD_ASPECT_RATIOS,
  googleSearch: false,
  thinking: false,
})
const capabilitiesFlash31 = geminiCapabilities({
  imageSizes: ['1K', '2K', '4K'],
  aspectRatios: PANORAMIC_ASPECT_RATIOS,
  googleSearch: true,
  thinking: true,
})

function classifyGeminiError(error: unknown): Error {
  if (error instanceof UpstreamImageError || error instanceof PublicImageError) {
    return error
  }
  if (error instanceof Error && error.cause instanceof UpstreamImageError) {
    return error.cause
  }
  // GeminiAPIError and other classified upstream failures carry a status code.
  const status = extractStatusCode(error)
  if (status !== undefined) {
    if (status === 401 || status === 403) {
      return new PublicImageError(
        'UPSTREAM_AUTH',
        'The Gemini endpoint refused access.',
        'Check IMAGE_API_KEY and model access.'
      )
    }
    if (status === 429) {
      return new PublicImageError(
        'UPSTREAM_RATE_LIMIT',
        'The Gemini endpoint rate limited the request.',
        'Wait and retry.'
      )
    }
    return new PublicImageError(
      'UPSTREAM_FAILURE',
      'The Gemini endpoint rejected the request.',
      'Check the endpoint and model configuration.'
    )
  }
  return new PublicImageError(
    'UPSTREAM_RESPONSE',
    'The Gemini response could not be interpreted.',
    'Retry with a supported prompt and endpoint.'
  )
}

export const geminiImageProvider: ImageProvider = {
  id: 'gemini',
  defaultBaseUrl: 'https://generativelanguage.googleapis.com',
  models: new Map([
    ['gemini-nano-banana-3', capabilities],
    ['gemini-3-pro-image', capabilities],
    ['gemini-3.1-flash-image', capabilitiesFlash31],
    ['gemini-nano-banana-2.1', capabilitiesFlash31],
    ['gemini-2.5-flash-image', capabilitiesFlash25],
  ]),
  nativeVariables: { GEMINI_THINKING_LEVEL: 'thinkingLevel' },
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
    const thinking = config.nativeOptions['thinkingLevel']?.toUpperCase()
    const params = {
      model: config.model,
      ...(thinking !== undefined && { thinkingLevel: thinking }),
      ...(request.imageSize !== undefined && { imageSize: request.imageSize }),
      ...(request.aspectRatio && { aspectRatio: request.aspectRatio }),
      ...(request.outputFormat && { outputFormat: request.outputFormat }),
      ...(request.transparentBackground && { transparentBackground: true }),
      ...(request.useGoogleSearch && { googleSearch: true }),
    }
    const budget = checkGeminiBodyBudget(
      request.prompt,
      params,
      input.references,
      boundCapabilities.limits?.maxRequestBodyBytes
    )
    if (!budget.success) {
      return budget
    }
    return Ok(params)
  },
  async loadTransport(): Promise<
    (job: import('../imageClient.js').ResolvedImageJob) => Promise<NormalizedImage>
  > {
    const { executeGeminiImage } = await import('./geminiClient.js')
    return executeGeminiImage
  },
  classifyError: classifyGeminiError,
}
