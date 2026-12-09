import type { ImageApiParams, ImageClient } from '../api/imageClient.js'
import { validateInputImages } from '../api/inputImages.js'
import type { TextClient } from '../api/textClient.js'
import type { ImageProvider } from '../types/mcp.js'
import { type Result, unwrapOrThrow } from '../types/result.js'
import type { Config } from '../utils/config.js'

type ImageOptions = Omit<ImageApiParams, 'prompt'>

interface ImageAdapter {
  createClient(config: Config): Result<ImageClient, Error>
  validateOptions(options: ImageOptions, config: Config): Result<unknown, Error>
}

export interface ImageProviderDefinition {
  readonly maxPromptTokens: number
  loadImageAdapter(): Promise<ImageAdapter>
  createTextClient(config: Config): Promise<TextClient>
}

const IMAGE_PROVIDERS = {
  gemini: {
    maxPromptTokens: 2000,
    async loadImageAdapter(): Promise<ImageAdapter> {
      const { createGeminiClient } = await import('../api/geminiClient.js')
      return {
        createClient: createGeminiClient,
        validateOptions: (options): Result<void, Error> =>
          validateInputImages('gemini', options.inputImages),
      }
    },
    async createTextClient(config): Promise<TextClient> {
      const { createGeminiTextClient } = await import('../api/geminiTextClient.js')
      return unwrapOrThrow(createGeminiTextClient(config))
    },
  },
  openai: {
    maxPromptTokens: 1000,
    async loadImageAdapter(): Promise<ImageAdapter> {
      const { createOpenAIImageClient, validateOpenAIOptions } = await import(
        '../api/openaiImageClient.js'
      )
      return { createClient: createOpenAIImageClient, validateOptions: validateOpenAIOptions }
    },
    async createTextClient(config): Promise<TextClient> {
      const { createOpenAITextClient } = await import('../api/openaiTextClient.js')
      return unwrapOrThrow(createOpenAITextClient(config))
    },
  },
  seedream: {
    maxPromptTokens: 384,
    async loadImageAdapter(): Promise<ImageAdapter> {
      const { createSeedreamImageClient, validateSeedreamCapabilities } = await import(
        '../api/seedreamImageClient.js'
      )
      return {
        createClient: createSeedreamImageClient,
        validateOptions: (options, config): Result<void, Error> =>
          validateSeedreamCapabilities(options, config.imageQuality),
      }
    },
    async createTextClient(config): Promise<TextClient> {
      const { createSeedreamTextClient } = await import('../api/seedreamTextClient.js')
      return unwrapOrThrow(createSeedreamTextClient(config))
    },
  },
} satisfies Record<ImageProvider, ImageProviderDefinition>

export function getImageProviderDefinition(provider: ImageProvider): ImageProviderDefinition {
  return IMAGE_PROVIDERS[provider]
}
