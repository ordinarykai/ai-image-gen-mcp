import { describe, expect, it } from 'vitest'
import { FileOperationError } from '../errors'

describe('FileOperationError', () => {
  describe('suggestion getter', () => {
    it.each([
      [
        'Failed to save image file: EACCES: permission denied',
        'Check file and directory permissions for the output path',
      ],
      [
        'Failed to save image file: ENOSPC: no space left on device',
        'Free up disk space or choose a different output directory',
      ],
      [
        'Failed to create directory: ENOENT: no such file or directory',
        'Ensure the output directory exists and is accessible',
      ],
      [
        'Failed to save image file: EMFILE: too many open files',
        'Close unused files or restart the application to free file handles',
      ],
      [
        'Failed to save image file: EROFS: read-only file system',
        'Choose a writable directory for file output',
      ],
      ['Failed to save image file', 'Check file system permissions and available disk space'],
    ])('derives the suggestion for "%s"', (message, suggestion) => {
      expect(new FileOperationError(message).suggestion).toBe(suggestion)
    })
  })
})
