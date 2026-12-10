export const OPENAI_NATIVE_QUALITY = ['auto', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type OpenAIQuality = (typeof OPENAI_NATIVE_QUALITY)[number]

export function isOpenAIQuality(value: unknown): value is OpenAIQuality {
  return OPENAI_NATIVE_QUALITY.some((quality) => quality === value)
}
