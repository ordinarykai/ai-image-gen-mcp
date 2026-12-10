import { lstatSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { InstanceConfig } from '../types/image.js'
import type { ImageProvider, ImageQuality } from '../types/mcp.js'
import { IMAGE_PROVIDER_VALUES, IMAGE_QUALITY_VALUES } from '../types/mcp.js'
import type { Result } from '../types/result.js'
import { Err, Ok } from '../types/result.js'
import { ConfigError } from './errors.js'

export interface Config {
  imageProvider: ImageProvider
  geminiApiKey: string
  openaiApiKey: string
  imageApiBaseUrl?: string | undefined
  arkApiKey: string
  imageOutputDir: string
  skipPromptEnhancement: boolean
  imageQuality: ImageQuality
}

/**
 * Environment-sourced shape before enum validation. `validateConfig` narrows
 * `imageProvider` and `imageQuality` to their union types.
 */
export interface UnvalidatedConfig extends Omit<Config, 'imageProvider' | 'imageQuality'> {
  imageProvider: string
  imageQuality: string
}

function isImageProvider(value: string): value is ImageProvider {
  return IMAGE_PROVIDER_VALUES.some((candidate) => candidate === value)
}

function isImageQuality(value: string): value is ImageQuality {
  return IMAGE_QUALITY_VALUES.some((candidate) => candidate === value)
}

const DEFAULT_CONFIG = {
  imageProvider: 'openai',
  imageOutputDir: './image',
  imageQuality: 'balanced',
} as const

export const MODELARK_BASE_URL = 'https://ark.ap-southeast.bytepluses.com/api/v3'

/** @public Common settings before the registry resolves the platform and profile. */
export interface CommonImageConfig
  extends Omit<InstanceConfig, 'baseUrl' | 'capabilityProfile' | 'nativeOptions'> {
  readonly baseUrl?: string
  readonly capabilityProfile?: string
}

const LEGACY_IMAGE_SETTINGS = {
  IMAGE_QUALITY: 'Remove IMAGE_QUALITY and use the native setting in the selected provider guide.',
  SKIP_PROMPT_ENHANCEMENT: 'Remove SKIP_PROMPT_ENHANCEMENT and prepare prompts in the client.',
}

/**
 * @public Ownership of every platform's native variable, so a bound instance can
 * reject variables that belong to a different platform even when that platform
 * is not registered in this process. Registered platforms may add more entries.
 */
export const PLATFORM_NATIVE_VARIABLES: Readonly<Record<ImageProvider, readonly string[]>> =
  Object.freeze({
    openai: ['OPENAI_IMAGE_QUALITY'],
    gemini: ['GEMINI_THINKING_LEVEL'],
    seedream: ['SEEDREAM_OPTIMIZE_PROMPT_MODE'],
  })

/** @public Also checks provider-owned default endpoints when binding an instance. */
export function parseImageBaseUrl(value: string): string {
  const url = URL.parse(value)
  const authority = value.match(/^https?:\/\/([^/?#]+)/i)?.[1]
  if (!url || !authority || authority.includes('@') || /[\s\\?#]/u.test(value)) {
    throw new ConfigError(
      'Invalid IMAGE_API_BASE_URL',
      'Use an absolute HTTP(S) base URL without credentials, a query, or a fragment.'
    )
  }
  return url.href
}

function validateOutputDirectory(value: string): string {
  const invalid = new ConfigError(
    'Invalid IMAGE_OUTPUT_DIR',
    'Set IMAGE_OUTPUT_DIR to a valid directory path.'
  )
  if (!value.trim() || value.includes('\0')) {
    throw invalid
  }
  const outputDir = resolve(value)
  let candidate = outputDir
  for (;;) {
    try {
      if (lstatSync(candidate, { throwIfNoEntry: false })) {
        if (statSync(candidate).isDirectory()) {
          return outputDir
        }
        break
      }
    } catch {
      break
    }
    const parent = dirname(candidate)
    if (parent === candidate) {
      throw invalid
    }
    candidate = parent
  }
  throw invalid
}

/** Read only common settings. Provider-specific settings are resolved by the registry. */
export function readInstanceConfig(
  env: NodeJS.ProcessEnv = process.env
): Result<CommonImageConfig, ConfigError> {
  const legacy = Object.entries(LEGACY_IMAGE_SETTINGS).find(([name]) => env[name] !== undefined)
  if (legacy) {
    const [name, migration] = legacy
    return Err(new ConfigError(`${name} is no longer supported`, migration))
  }
  const provider = (env['IMAGE_PROVIDER'] ?? DEFAULT_CONFIG.imageProvider).trim()
  const model = env['IMAGE_MODEL']?.trim()
  const capabilityProfile = env['IMAGE_MODEL_PROFILE']?.trim()
  const apiKey = env['IMAGE_API_KEY']?.trim()
  if (!provider) {
    return Err(
      new ConfigError('Invalid IMAGE_PROVIDER', 'Set IMAGE_PROVIDER to an installed provider.')
    )
  }
  if (!model || Buffer.byteLength(model, 'utf8') > 128 || /\p{Cc}/u.test(model)) {
    return Err(
      new ConfigError(
        'Invalid IMAGE_MODEL (expected 1–128 UTF-8 bytes)',
        'Set IMAGE_MODEL to a non-empty model identifier of at most 128 UTF-8 bytes.'
      )
    )
  }
  if (capabilityProfile === '') {
    return Err(
      new ConfigError(
        'Invalid IMAGE_MODEL_PROFILE',
        'Use a supported capability profile or omit the setting.'
      )
    )
  }
  if (!apiKey || !/^[\x21-\x7e]+$/u.test(apiKey)) {
    return Err(
      new ConfigError(
        'Invalid IMAGE_API_KEY',
        'Set IMAGE_API_KEY to the credential for the configured endpoint.'
      )
    )
  }
  try {
    const baseUrl = env['IMAGE_API_BASE_URL']?.trim()
    return Ok({
      provider,
      model,
      apiKey,
      outputDir: validateOutputDirectory(env['IMAGE_OUTPUT_DIR'] ?? DEFAULT_CONFIG.imageOutputDir),
      ...(baseUrl !== undefined && { baseUrl: parseImageBaseUrl(baseUrl) }),
      ...(capabilityProfile !== undefined && { capabilityProfile }),
    })
  } catch (error) {
    if (error instanceof ConfigError) {
      return Err(error)
    }
    throw error
  }
}

export function getProviderBaseUrl(config: Config, provider: ImageProvider): string | undefined {
  return config.imageProvider === provider ? config.imageApiBaseUrl : undefined
}

function readEnv(name: string): string | undefined {
  const value = process.env[name]
  if (!value || value === 'undefined' || value === 'null') {
    return undefined
  }
  return value
}

type ProviderCredentialConfig = {
  configKey: 'geminiApiKey' | 'openaiApiKey' | 'arkApiKey'
  environmentVariable: 'IMAGE_API_KEY'
}

const PROVIDER_CREDENTIALS = {
  gemini: {
    configKey: 'geminiApiKey',
    environmentVariable: 'IMAGE_API_KEY',
  },
  openai: {
    configKey: 'openaiApiKey',
    environmentVariable: 'IMAGE_API_KEY',
  },
  seedream: {
    configKey: 'arkApiKey',
    environmentVariable: 'IMAGE_API_KEY',
  },
} as const satisfies Record<ImageProvider, ProviderCredentialConfig>

/**
 * Validates the API credentials required by a single image provider.
 *
 * Provider selection is a per-request concern, so this check runs after each
 * request resolves its effective provider.
 */
export function validateProviderCredentials(
  config: Config,
  provider: ImageProvider
): Result<Config, ConfigError> {
  const { configKey, environmentVariable } = PROVIDER_CREDENTIALS[provider]
  const credential = config[configKey]

  if (!credential || credential.trim().length === 0) {
    return Err(
      new ConfigError(
        `The selected image provider "${provider}" is not configured on this server.`,
        `Ask the user to configure ${environmentVariable} and restart the MCP server. After the server restarts, retry generate_image with provider "${provider}".`
      )
    )
  }

  return Ok(config)
}

export function validateConfig(config: UnvalidatedConfig): Result<Config, ConfigError> {
  const { imageProvider, imageQuality } = config

  if (!isImageProvider(imageProvider)) {
    return Err(
      new ConfigError(
        `Invalid IMAGE_PROVIDER value: "${config.imageProvider}". Valid options: ${IMAGE_PROVIDER_VALUES.join(', ')}`,
        `Set IMAGE_PROVIDER to one of: ${IMAGE_PROVIDER_VALUES.join(', ')}`
      )
    )
  }

  if (!config.imageOutputDir || config.imageOutputDir.trim().length === 0) {
    return Err(
      new ConfigError(
        'IMAGE_OUTPUT_DIR cannot be empty',
        'Set IMAGE_OUTPUT_DIR to a valid directory path'
      )
    )
  }

  if (!isImageQuality(imageQuality)) {
    return Err(
      new ConfigError(
        `Invalid IMAGE_QUALITY value: "${config.imageQuality}". Valid options: ${IMAGE_QUALITY_VALUES.join(', ')}`,
        `Set IMAGE_QUALITY to one of: ${IMAGE_QUALITY_VALUES.join(', ')}`
      )
    )
  }

  return Ok({ ...config, imageProvider, imageQuality })
}

export function getConfig(): Result<Config, ConfigError> {
  const config: UnvalidatedConfig = {
    imageProvider: readEnv('IMAGE_PROVIDER') || DEFAULT_CONFIG.imageProvider,
    geminiApiKey: readEnv('IMAGE_API_KEY') || '',
    openaiApiKey: readEnv('IMAGE_API_KEY') || '',
    imageApiBaseUrl: readEnv('IMAGE_API_BASE_URL')?.trim() || undefined,
    arkApiKey: readEnv('IMAGE_API_KEY') || '',
    imageOutputDir: readEnv('IMAGE_OUTPUT_DIR') || DEFAULT_CONFIG.imageOutputDir,
    skipPromptEnhancement: readEnv('SKIP_PROMPT_ENHANCEMENT') === 'true',
    imageQuality: readEnv('IMAGE_QUALITY') || DEFAULT_CONFIG.imageQuality,
  }

  return validateConfig(config)
}
