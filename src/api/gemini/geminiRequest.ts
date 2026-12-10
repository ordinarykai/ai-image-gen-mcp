import type { ReferenceDescriptor, ReferenceImage } from '../../types/image.js'
import {
  assertInlineBudget,
  measureInlineRequestFromDescriptors,
  toBase64,
} from '../inputImages.js'

export const MAX_GEMINI_REQUEST_BODY_BYTES = 19_999_999

export function buildGeminiBody(
  prompt: string,
  params: Readonly<Record<string, unknown>>,
  references: readonly ReferenceImage[]
): Record<string, unknown> {
  const imageConfig = {
    ...(params['imageSize'] !== undefined && { imageSize: params['imageSize'] }),
    ...(params['aspectRatio'] !== undefined && { aspectRatio: params['aspectRatio'] }),
    ...(params['transparentBackground'] === true && { background: 'TRANSPARENT' }),
  }
  const generationConfig = {
    responseModalities: ['IMAGE'],
    ...(params['thinkingLevel'] !== undefined && {
      thinkingConfig: { thinkingLevel: params['thinkingLevel'] },
    }),
    ...(Object.keys(imageConfig).length > 0 && { imageConfig }),
    ...(params['outputFormat'] !== undefined && {
      responseFormat: {
        image: {
          mimeType: params['outputFormat'] === 'jpeg' ? 'IMAGE_JPEG' : 'IMAGE_PNG',
          delivery: 'INLINE',
        },
      },
    }),
  }
  return {
    contents: [
      {
        role: 'user',
        parts: [
          ...references.map(({ data, mimeType }) => ({
            inlineData: { data: toBase64(data), mimeType },
          })),
          { text: prompt },
        ],
      },
    ],
    generationConfig,
    ...(params['googleSearch'] === true && {
      tools: [{ googleSearch: { searchTypes: { webSearch: {}, imageSearch: {} } } }],
    }),
  }
}

export function checkGeminiBodyBudget(
  prompt: string,
  params: Readonly<Record<string, unknown>>,
  references: readonly Pick<ReferenceDescriptor, 'mimeType' | 'byteLength'>[],
  maxBytes = MAX_GEMINI_REQUEST_BODY_BYTES
): ReturnType<typeof assertInlineBudget> {
  return assertInlineBudget(
    Math.min(maxBytes, MAX_GEMINI_REQUEST_BODY_BYTES),
    measureInlineRequestFromDescriptors(references, (items) =>
      buildGeminiBody(prompt, params, items)
    )
  )
}
