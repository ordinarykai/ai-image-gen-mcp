import type { ResponseCreateParamsNonStreaming } from 'openai/resources/responses/responses'
import type { ReferenceImage } from '../types/image.js'
import type { Result } from '../types/result.js'
import { Err, Ok } from '../types/result.js'
import { ImageAPIError } from '../utils/errors.js'
import { toBase64 } from './inputImages.js'
import { MAX_TEXT_PROMPT_LENGTH } from './textClient.js'

type OpenAICompatibleInput = NonNullable<ResponseCreateParamsNonStreaming['input']>

export function buildOpenAICompatibleInput(
  prompt: string,
  images: ReferenceImage[] = []
): OpenAICompatibleInput {
  if (images.length === 0) {
    return prompt
  }

  return [
    {
      role: 'user' as const,
      content: [
        {
          type: 'input_text' as const,
          text: prompt,
        },
        ...images.map(({ data, mimeType }) => ({
          type: 'input_image' as const,
          image_url: `data:${mimeType};base64,${toBase64(data)}`,
          detail: 'auto' as const,
        })),
      ],
    },
  ]
}

export function validateOpenAICompatiblePrompt(prompt: string): Result<true, ImageAPIError> {
  if (!prompt || prompt.trim().length === 0) {
    return Err(new ImageAPIError('Empty prompt provided', 'Please provide a non-empty prompt'))
  }

  if (prompt.length > MAX_TEXT_PROMPT_LENGTH) {
    return Err(new ImageAPIError('Prompt too long', 'Please provide a shorter prompt'))
  }

  return Ok(true)
}
