import { geminiImageProvider } from '../api/gemini/capabilities.js'
import type {
  ImageApiParams,
  ImageClient,
  ImageProviderBinding,
  ModelCapabilities,
  ImageProvider as Platform,
} from '../api/imageClient.js'
import { validateInputImages } from '../api/inputImages.js'
import { openAIImageProvider } from '../api/openai/capabilities.js'
import { seedreamImageProvider } from '../api/seedream/capabilities.js'
import type { TextClient } from '../api/textClient.js'
import type { InstanceConfig, NormalizedImage } from '../types/image.js'
import type { ImageProvider } from '../types/mcp.js'
import { type Result, unwrapOrThrow } from '../types/result.js'
import {
  type Config,
  PLATFORM_NATIVE_VARIABLES,
  parseImageBaseUrl,
  readInstanceConfig,
} from '../utils/config.js'
import { ConfigError } from '../utils/errors.js'

function bindNativeOptions(
  platform: Platform,
  capabilities: ModelCapabilities,
  env: NodeJS.ProcessEnv
): InstanceConfig['nativeOptions'] {
  const options: Record<string, string> = {}
  for (const [variable, key] of Object.entries(platform.nativeVariables)) {
    const setting = capabilities.nativeOptions[key]
    const configured = env[variable]?.trim()
    if (configured !== undefined && !setting?.values.includes(configured)) {
      throw new ConfigError(
        `Invalid ${variable}`,
        'Use a value supported by the model profile or omit the variable.'
      )
    }
    const value = configured ?? setting?.defaultValue
    if (value !== undefined) {
      options[key] = value
    }
  }
  return Object.freeze(options)
}

export interface ImageProviderRegistry {
  bind(env?: NodeJS.ProcessEnv): ImageProviderBinding
}

function createBinding(
  platform: Platform,
  config: InstanceConfig,
  capabilities: ModelCapabilities
): ImageProviderBinding {
  let transport: ReturnType<Platform['loadTransport']> | undefined
  return {
    config,
    capabilities,
    nativeVariables: Object.keys(platform.nativeVariables),
    preflight: (input) => platform.preflight(config, capabilities, input),
    async execute(job): Promise<NormalizedImage> {
      try {
        job.signal.throwIfAborted()
        transport ??= platform.loadTransport().catch((error: unknown) => {
          transport = undefined
          throw error
        })
        const execute = await transport
        job.signal.throwIfAborted()
        return await execute({ ...job, config, capabilities })
      } catch (error) {
        job.signal.throwIfAborted()
        throw platform.classifyError(error)
      }
    },
  }
}

function validateNativeOwners(
  env: NodeJS.ProcessEnv,
  provider: string,
  owners: ReadonlyMap<string, string>
): void {
  for (const [variable, owner] of owners) {
    if (owner !== provider && env[variable] !== undefined) {
      throw new ConfigError(
        `Invalid ${variable} for IMAGE_PROVIDER`,
        `Remove ${variable} or select ${owner}.`
      )
    }
  }
}

/** Bind production and injected platform definitions through the same startup path. */
export function createImageProviderRegistry(
  definitions: readonly Platform[]
): ImageProviderRegistry {
  const providers = new Map(definitions.map((platform) => [platform.id, platform]))
  if (providers.size !== definitions.length) {
    throw new Error('Duplicate image provider registration.')
  }
  const nativeOwners = new Map<string, string>()
  for (const [owner, variables] of Object.entries(PLATFORM_NATIVE_VARIABLES)) {
    for (const variable of variables) {
      nativeOwners.set(variable, owner)
    }
  }
  for (const platform of definitions) {
    for (const variable of Object.keys(platform.nativeVariables)) {
      nativeOwners.set(variable, platform.id)
    }
  }

  return {
    bind(env = process.env): ImageProviderBinding {
      const common = unwrapOrThrow(readInstanceConfig(env))
      const platform = providers.get(common.provider)
      if (!platform) {
        throw new ConfigError(
          'Invalid IMAGE_PROVIDER',
          `Choose from ${[...providers.keys()].join(', ')}.`
        )
      }
      validateNativeOwners(env, platform.id, nativeOwners)
      const known =
        platform.modelProfiles?.get(common.model) ??
        (platform.models.has(common.model) ? common.model : undefined)
      if (known && common.capabilityProfile !== undefined && common.capabilityProfile !== known) {
        throw new ConfigError(
          'IMAGE_MODEL_PROFILE conflicts with the known model',
          `Omit IMAGE_MODEL_PROFILE or set it to ${known}.`
        )
      }
      const capabilityProfile = common.capabilityProfile ?? known
      const capabilities = capabilityProfile && platform.models.get(capabilityProfile)
      if (!capabilityProfile || !capabilities) {
        throw new ConfigError(
          'Invalid or missing IMAGE_MODEL_PROFILE',
          'Use a known IMAGE_MODEL or select a verified profile for IMAGE_PROVIDER.'
        )
      }
      const config: InstanceConfig = Object.freeze({
        ...common,
        capabilityProfile,
        baseUrl: parseImageBaseUrl(common.baseUrl ?? platform.defaultBaseUrl),
        nativeOptions: bindNativeOptions(platform, capabilities, env),
      })
      unwrapOrThrow(platform.validateConfig(config))
      return createBinding(platform, config, capabilities)
    },
  }
}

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

/** Construct the production registry with the migrated platform modules. */
export function createProductionImageProviderRegistry(): ImageProviderRegistry {
  return createImageProviderRegistry([
    openAIImageProvider,
    geminiImageProvider,
    seedreamImageProvider,
  ])
}
