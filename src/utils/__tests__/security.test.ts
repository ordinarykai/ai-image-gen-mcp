import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SecurityManager } from '../security'

describe('SecurityManager', () => {
  let securityManager: SecurityManager

  beforeEach(() => {
    securityManager = new SecurityManager()
  })

  describe('file name sanitization', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    it.each([
      ['keeps an ordinary name', 'my photo.png', 'my photo.png'],
      ['removes path separators and null bytes', 'dir/sub\\name\0.png', 'dirsubname.png'],
      ['removes control characters', 'a\u0001b\u007f.png', 'ab.png'],
      ['strips leading and trailing dots', '..hidden.png..', 'hidden.png'],
      ['trims surrounding whitespace', '  name.png  ', 'name.png'],
    ])('%s', (_behavior, fileName, expected) => {
      expect(securityManager.sanitizeFilename(fileName)).toBe(expected)
    })

    it.each([
      ['only dots', '...'],
      ['only separators', '/\\/'],
    ])('falls back to a timestamped name when the input is %s', (_condition, fileName) => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-01-02T03:04:05.678Z'))

      expect(securityManager.sanitizeFilename(fileName)).toBe('secure-file-1767323045678')
    })
  })
})
