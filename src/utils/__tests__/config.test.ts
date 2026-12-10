import { describe, expect, it } from 'vitest'
import { readInstanceConfig } from '../config'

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
})
