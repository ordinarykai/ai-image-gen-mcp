import { describe, expect, it } from 'vitest'
import { validatePrompt } from '../inputValidator'

describe('inputValidator', () => {
  describe('validatePrompt', () => {
    it('should return error for empty prompt', () => {
      const result = validatePrompt('')

      expect(result.success).toBe(false)
      if (!result.success) {
        expect(result.error.message).toBe(
          'Prompt must be between 1 and 4000 characters. Current length: 0'
        )
      }
    })

    it('should return error for prompt exceeding 4000 characters', () => {
      const result = validatePrompt('a'.repeat(4001))

      expect(result.success).toBe(false)
      if (!result.success) {
        expect(result.error.message).toBe(
          'Prompt must be between 1 and 4000 characters. Current length: 4001'
        )
        expect(result.error.suggestion).toBe('Please shorten your prompt by 1 characters.')
      }
    })

    it('should return success for prompt at boundary (1 character)', () => {
      const boundaryPrompt = 'a'

      const result = validatePrompt(boundaryPrompt)

      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data).toBe(boundaryPrompt)
      }
    })

    it('should return success for prompt at boundary (4000 characters)', () => {
      const boundaryPrompt = 'a'.repeat(4000)

      const result = validatePrompt(boundaryPrompt)

      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data).toBe(boundaryPrompt)
      }
    })

    it.each([
      ['whitespace only', '   '],
      ['a number', 123],
      ['missing', undefined],
    ])('should reject a prompt that is %s', (_condition, prompt) => {
      const result = validatePrompt(prompt)

      expect(result.success).toBe(false)
      if (!result.success) {
        expect(result.error.message).toBe('Prompt must be a non-empty string')
      }
    })
  })
})
