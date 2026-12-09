import type { Content, GenerateContentConfig, GoogleGenAIOptions } from '@google/genai'
import type { ReferenceImage } from '../types/image.js'
import type { Result } from '../types/result.js'
import { Err, Ok } from '../types/result.js'
import { type Config, getProviderBaseUrl } from '../utils/config.js'
import { GeminiAPIError } from '../utils/errors.js'
import { measureInlineImageRequest, toBase64 } from './inputImages.js'

const MAX_INLINE_REQUEST_BYTES = 20_000_000

/** `v1` rejects `imageConfig.background`, and prompt enhancement is verified only on `v1beta`. */
const GEMINI_API_VERSION = 'v1beta'

export function getGeminiClientOptions(config: Config): GoogleGenAIOptions {
  const baseUrl = getProviderBaseUrl(config, 'gemini')
  return {
    apiKey: config.geminiApiKey,
    apiVersion: GEMINI_API_VERSION,
    ...(baseUrl && { httpOptions: { baseUrl } }),
  }
}

export function buildGeminiContents(prompt: string, images: ReferenceImage[] = []): Content[] {
  return [
    {
      role: 'user',
      parts: [
        ...images.map(({ data, mimeType }) => ({ inlineData: { data: toBase64(data), mimeType } })),
        { text: prompt },
      ],
    },
  ]
}

/** Include the SDK's wire envelope, not just decoded image bytes. */
export function validateGeminiRequestSize(
  prompt: string,
  images: ReferenceImage[] | undefined,
  config: GenerateContentConfig
): Result<void, GeminiAPIError> {
  const generationConfig = { ...config }
  delete generationConfig.abortSignal
  delete generationConfig.systemInstruction
  delete generationConfig.tools
  const requestSize = measureInlineImageRequest(images, (sizeCheckImages) => ({
    contents: buildGeminiContents(prompt, sizeCheckImages),
    generationConfig,
    ...(config.systemInstruction !== undefined && {
      systemInstruction:
        typeof config.systemInstruction === 'string'
          ? { role: 'user', parts: [{ text: config.systemInstruction }] }
          : config.systemInstruction,
    }),
    ...(config.tools !== undefined && { tools: config.tools }),
  }))
  if (requestSize >= MAX_INLINE_REQUEST_BYTES) {
    return Err(
      new GeminiAPIError(
        'Gemini inline request must be smaller than 20 MB',
        'Reduce reference image sizes or the number of images'
      )
    )
  }
  return Ok(undefined)
}
