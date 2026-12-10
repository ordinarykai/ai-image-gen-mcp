import { describe, expect, it, vi } from 'vitest'
import type { ImageProvider, ModelCapabilities } from '../../api/imageClient.js'
import { imageFixture } from '../../tests/helpers/imageFixtures.js'
import { Ok } from '../../types/result.js'
import {
  createImageProviderRegistry,
  createProductionImageProviderRegistry,
} from '../imageProviderRegistry.js'

const capabilities: ModelCapabilities = {
  generate: {
    imageSizes: ['1K'],
    aspectRatios: ['1:1'],
    outputFormats: ['png'],
    responseMimeTypes: ['image/png'],
    transparentBackground: false,
    googleSearch: false,
  },
  nativeOptions: { mode: { values: ['fast', 'standard'], defaultValue: 'standard' } },
}
const loadTransport = vi.fn<ImageProvider['loadTransport']>()
const platform: ImageProvider = {
  id: 'test',
  defaultBaseUrl: 'https://images.example/v1',
  models: new Map([['test-profile', capabilities]]),
  modelProfiles: new Map([['test-model', 'test-profile']]),
  nativeVariables: { TEST_IMAGE_MODE: 'mode' },
  validateConfig: () => Ok(undefined),
  preflight: (config) => Ok(config.nativeOptions),
  loadTransport,
  classifyError: () => new Error('Image request failed'),
}
const env = { IMAGE_PROVIDER: 'test', IMAGE_MODEL: 'test-model', IMAGE_API_KEY: 'test-key' }
const registry = createImageProviderRegistry([
  platform,
  { ...platform, id: 'other', nativeVariables: { OTHER_IMAGE_MODE: 'mode' } },
])

describe('image provider registry', () => {
  it.each([
    ['openai', 'gpt-image-2.6-flare'],
    ['gemini', 'gemini-nano-banana-3'],
    ['seedream', 'dola-seedream-5-0-pro-260628'],
  ])('validates model and deployment identifiers for %s at binding', (provider, model) => {
    const production = createProductionImageProviderRegistry()
    const config = { IMAGE_PROVIDER: provider, IMAGE_MODEL: model, IMAGE_API_KEY: 'test-key' }
    expect(production.bind(config).config.model).toBe(model)
    const alias = { ...config, IMAGE_MODEL: 'relay-image', IMAGE_MODEL_PROFILE: model }
    expect(production.bind(alias).config.model).toBe('relay-image')
    for (const invalid of ['a/b', 'a\\b', 'a?b', 'a#b', 'a b']) {
      expect(() => production.bind({ ...alias, IMAGE_MODEL: invalid })).toThrow(
        /^Invalid IMAGE_MODEL$/u
      )
    }
  })

  it('binds known models and capability defaults without loading the transport', () => {
    const binding = registry.bind(env)
    expect(binding.config.capabilityProfile).toBe('test-profile')
    expect(binding.config.nativeOptions).toEqual({ mode: 'standard' })
    expect(binding.capabilities).toBe(capabilities)
    expect(loadTransport).not.toHaveBeenCalled()
  })

  it('requires a valid same-platform profile for an unknown alias', () => {
    expect(() => registry.bind({ ...env, IMAGE_MODEL: 'relay' })).toThrow('IMAGE_MODEL_PROFILE')
    expect(() =>
      registry.bind({ ...env, IMAGE_MODEL: 'relay', IMAGE_MODEL_PROFILE: 'other' })
    ).toThrow('IMAGE_MODEL_PROFILE')
    expect(
      registry.bind({ ...env, IMAGE_MODEL: 'relay', IMAGE_MODEL_PROFILE: 'test-profile' }).config
        .model
    ).toBe('relay')
  })

  it('rejects conflicting profiles and empty or cross-platform native variables', () => {
    expect(() => registry.bind({ ...env, IMAGE_MODEL_PROFILE: 'other' })).toThrow('known model')
    expect(() => registry.bind({ ...env, OTHER_IMAGE_MODE: '' })).toThrow('OTHER_IMAGE_MODE')
    expect(() => registry.bind({ ...env, TEST_IMAGE_MODE: '' })).toThrow('TEST_IMAGE_MODE')
    expect(registry.bind({ ...env, TEST_IMAGE_MODE: 'fast' }).config.nativeOptions).toEqual({
      mode: 'fast',
    })
  })

  it('validates credentials and endpoint configuration locally', () => {
    expect(() => registry.bind({ ...env, IMAGE_API_BASE_URL: 'https://user@host/v1' })).toThrow(
      'IMAGE_API_BASE_URL'
    )
    expect(() => registry.bind({ ...env, IMAGE_API_KEY: '' })).toThrow('IMAGE_API_KEY')
  })

  it('loads only on execution and passes the frozen configuration and original signal', async () => {
    const image = { data: imageFixture('png'), mimeType: 'image/png' as const }
    const execute = vi.fn(async () => image)
    loadTransport.mockResolvedValue(execute)
    const binding = registry.bind(env)
    const signal = new AbortController().signal
    const job = {
      prompt: 'the prompt',
      operation: 'generate' as const,
      nativeParams: {},
      references: [],
      output: { directory: 'image', targets: {} },
      signal,
    }
    await expect(binding.execute(job)).resolves.toEqual(image)
    await expect(binding.execute(job)).resolves.toEqual(image)
    expect(loadTransport).toHaveBeenCalledOnce()
    expect(execute).toHaveBeenLastCalledWith({ ...job, config: binding.config, capabilities })
    expect(Object.isFrozen(binding.config)).toBe(true)
  })
})
