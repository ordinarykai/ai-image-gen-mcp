import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  getConfig,
  readInstanceConfig,
  validateConfig,
  validateProviderCredentials,
} from '../config'
import { ConfigError } from '../errors'

describe('config', () => {
  describe('instance configuration', () => {
    const env = { IMAGE_MODEL: 'relay-model', IMAGE_API_KEY: 'test-key' }

    it.each([undefined, '', '   ', '图'.repeat(43)])('rejects invalid model %s', (model) => {
      expect(readInstanceConfig({ ...env, IMAGE_MODEL: model }).success).toBe(false)
    })

    it('accepts a 128-byte deployment alias without changing it', () => {
      const model = `${'图'.repeat(42)}ab`
      const result = readInstanceConfig({ ...env, IMAGE_MODEL: model })
      expect(result.success && result.data.model).toBe(model)
    })

    it.each(['IMAGE_QUALITY', 'SKIP_PROMPT_ENHANCEMENT'])('rejects empty legacy %s', (key) => {
      const result = readInstanceConfig({ ...env, [key]: '' })
      expect(result.success).toBe(false)
      if (!result.success) {
        expect(result.error.message).toContain(key)
      }
    })

    it.each([
      { IMAGE_API_KEY: '' },
      { IMAGE_API_KEY: '  ' },
      { IMAGE_API_BASE_URL: 'https://user:password@example.com/v1' },
      { IMAGE_API_BASE_URL: 'https://example.com/v1?x=1' },
    ])('rejects invalid common configuration %j', (overrides) => {
      expect(readInstanceConfig({ ...env, ...overrides }).success).toBe(false)
    })
  })
  const originalEnv = process.env

  beforeEach(() => {
    process.env = { ...originalEnv }
    delete process.env.IMAGE_PROVIDER
    delete process.env.IMAGE_API_KEY
    delete process.env.IMAGE_OUTPUT_DIR
    delete process.env.IMAGE_QUALITY
    delete process.env.SKIP_PROMPT_ENHANCEMENT
  })

  afterEach(() => {
    process.env = originalEnv
  })

  describe('validateConfig', () => {
    it('should validate settings without requiring provider credentials', () => {
      const config = {
        imageProvider: 'gemini' as const,
        geminiApiKey: '',
        openaiApiKey: '',
        arkApiKey: '',
        imageOutputDir: './output',
        skipPromptEnhancement: false,
        imageQuality: 'fast' as const,
      }

      const result = validateConfig(config)

      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data).toEqual(config)
      }
    })

    it('should reject invalid imageQuality value', () => {
      const config = {
        imageProvider: 'gemini' as const,
        geminiApiKey: 'valid-api-key-12345',
        openaiApiKey: '',
        arkApiKey: '',
        imageOutputDir: './output',
        skipPromptEnhancement: false,
        imageQuality: 'invalid',
      }

      const result = validateConfig(config)

      expect(result.success).toBe(false)
      if (!result.success) {
        expect(result.error).toBeInstanceOf(ConfigError)
        expect(result.error.message).toBe(
          'Invalid IMAGE_QUALITY value: "invalid". Valid options: fast, balanced, quality'
        )
      }
    })

    it('should reject an output directory that is only whitespace', () => {
      const result = validateConfig({
        imageProvider: 'gemini',
        geminiApiKey: '',
        openaiApiKey: '',
        arkApiKey: '',
        imageOutputDir: '   ',
        skipPromptEnhancement: false,
        imageQuality: 'fast',
      })

      expect(result.success).toBe(false)
      if (!result.success) {
        expect(result.error).toBeInstanceOf(ConfigError)
        expect(result.error.message).toBe('IMAGE_OUTPUT_DIR cannot be empty')
      }
    })
  })

  describe('validateProviderCredentials', () => {
    const configWithoutCredentials = {
      imageProvider: 'gemini' as const,
      geminiApiKey: '',
      openaiApiKey: '',
      arkApiKey: '',
      imageOutputDir: './output',
      skipPromptEnhancement: false,
      imageQuality: 'fast' as const,
    }

    it.each([
      ['gemini' as const, { geminiApiKey: 'x' }],
      ['openai' as const, { openaiApiKey: 'x' }],
      ['seedream' as const, { arkApiKey: 'x' }],
    ])('should accept %s credentials without inferring a key format', (provider, credentials) => {
      const config = { ...configWithoutCredentials, ...credentials }

      const result = validateProviderCredentials(config, provider)

      expect(result.success).toBe(true)
    })

    it.each([
      ['gemini' as const, { geminiApiKey: '' }, 'IMAGE_API_KEY'],
      ['gemini' as const, { geminiApiKey: ' \t\n ' }, 'IMAGE_API_KEY'],
      ['openai' as const, { openaiApiKey: '' }, 'IMAGE_API_KEY'],
      ['openai' as const, { openaiApiKey: ' \t\n ' }, 'IMAGE_API_KEY'],
      ['seedream' as const, { arkApiKey: '' }, 'IMAGE_API_KEY'],
      ['seedream' as const, { arkApiKey: ' \t\n ' }, 'IMAGE_API_KEY'],
    ])(
      'should guide the caller when %s credentials are missing',
      (provider, credentials, environmentVariable) => {
        const config = { ...configWithoutCredentials, ...credentials }

        const result = validateProviderCredentials(config, provider)

        expect(result.success).toBe(false)
        if (!result.success) {
          expect(result.error).toBeInstanceOf(ConfigError)
          expect(result.error.message).toBe(
            `The selected image provider "${provider}" is not configured on this server.`
          )
          expect(result.error.suggestion).toBe(
            `Ask the user to configure ${environmentVariable} and restart the MCP server. After the server restarts, retry generate_image with provider "${provider}".`
          )
        }
      }
    )
  })

  describe('getConfig', () => {
    it('should return config with default values when environment variables are not set', () => {
      const result = getConfig()

      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data).toMatchObject({
          imageProvider: 'openai',
          geminiApiKey: '',
          openaiApiKey: '',
          arkApiKey: '',
          imageOutputDir: './image',
          imageQuality: 'balanced',
        })
      }
    })

    it('should read a custom IMAGE_OUTPUT_DIR', () => {
      process.env.IMAGE_OUTPUT_DIR = '/custom/output'

      const result = getConfig()

      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data.imageOutputDir).toBe('/custom/output')
      }
    })

    it('should fall back to ./image when IMAGE_OUTPUT_DIR is an empty string', () => {
      process.env.IMAGE_OUTPUT_DIR = ''

      const result = getConfig()

      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data.imageOutputDir).toBe('./image')
      }
    })

    it('should read IMAGE_PROVIDER from environment', () => {
      process.env.IMAGE_PROVIDER = 'seedream'

      const result = getConfig()

      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data.imageProvider).toBe('seedream')
      }
    })

    it('should reject an unknown IMAGE_PROVIDER', () => {
      process.env.IMAGE_PROVIDER = 'midjourney'

      const result = getConfig()

      expect(result.success).toBe(false)
      if (!result.success) {
        expect(result.error).toBeInstanceOf(ConfigError)
        expect(result.error.message).toBe(
          'Invalid IMAGE_PROVIDER value: "midjourney". Valid options: gemini, openai, seedream'
        )
      }
    })

    it.each([
      ['true', true],
      ['false', false],
      [undefined, false],
    ])('should read SKIP_PROMPT_ENHANCEMENT=%s as %s', (value, expected) => {
      if (value !== undefined) {
        process.env.SKIP_PROMPT_ENHANCEMENT = value
      }

      const result = getConfig()

      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data.skipPromptEnhancement).toBe(expected)
      }
    })

    it.each([
      ['IMAGE_API_KEY', 'geminiApiKey' as const],
      ['IMAGE_API_KEY', 'openaiApiKey' as const],
      ['IMAGE_API_KEY', 'arkApiKey' as const],
    ])('should preserve %s exactly as configured', (environmentVariable, configKey) => {
      const credential = ' \ttest-api-key\n '
      process.env[environmentVariable] = credential

      const result = getConfig()

      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data[configKey]).toBe(credential)
      }
    })

    it('should read IMAGE_QUALITY env var', () => {
      process.env.IMAGE_QUALITY = 'quality'

      const result = getConfig()

      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data.imageQuality).toBe('quality')
      }
    })

    it('should reject invalid IMAGE_QUALITY env var', () => {
      process.env.IMAGE_QUALITY = 'ultra'

      const result = getConfig()

      expect(result.success).toBe(false)
      if (!result.success) {
        expect(result.error.message).toContain('Invalid IMAGE_QUALITY')
      }
    })
  })
})
