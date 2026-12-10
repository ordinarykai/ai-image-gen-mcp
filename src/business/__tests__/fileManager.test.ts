import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { afterEach, describe, expect, it, type Mock, vi } from 'vitest'
import { imageFixture, truncatedImageFixture } from '../../tests/helpers/imageFixtures.js'
import { MAX_IMAGE_SIZE } from '../../types/image'
import { InputValidationError } from '../../utils/errors'
import * as fileManager from '../fileManager'

const inputFileSystem: { open: Mock } = vi.hoisted(() => ({ open: vi.fn() }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  inputFileSystem.open.mockImplementation(actual.open)
  return { ...actual, default: { ...actual.default, open: inputFileSystem.open } }
})

describe('FileManager', () => {
  const testOutputDir = path.join(process.cwd(), 'tmp', 'test-output')
  const allowedImages = ['image/png', 'image/jpeg', 'image/webp'] as const

  afterEach(async () => {
    try {
      await fs.rm(testOutputDir, { recursive: true })
    } catch {
      // A test may fail before creating the directory.
    }
  })

  describe('reference preflight and reading', () => {
    it('resolves symlinks before validating the target extension and MIME type', async () => {
      const targetDir = path.join(testOutputDir, 'target')
      const targetPath = path.join(targetDir, 'target.webp')
      const linkPath = path.join(testOutputDir, 'input.png')
      await fs.mkdir(targetDir, { recursive: true })
      await fs.writeFile(targetPath, imageFixture('webp'))

      // Directory junctions exercise real path resolution without Windows symlink privileges.
      const useJunction = process.platform === 'win32'
      await fs.rm(linkPath, { recursive: true, force: true })
      await fs.symlink(
        useJunction ? targetDir : targetPath,
        linkPath,
        useJunction ? 'junction' : 'file'
      )
      const inputPath = useJunction ? path.join(linkPath, 'target.webp') : linkPath
      const inputImage = await fileManager.readAdmittedReference(
        await fileManager.preflightReference(inputPath, 1, allowedImages)
      )

      expect(inputImage).toEqual({ data: imageFixture('webp'), mimeType: 'image/webp' })
      expect(inputFileSystem.open).toHaveBeenLastCalledWith(
        await fs.realpath(targetPath),
        expect.any(Number)
      )
    })

    it.each([
      ['a null byte', '/tmp/image.png\0.exe', 'Null byte detected in file path'],
      ['a traversal segment', '/tmp/../etc/passwd', 'Path traversal attempt detected'],
      ['an unresolvable path', '/tmp/nonexistent-file-12345.png', 'File path cannot be resolved'],
    ])('rejects a path with %s', async (_condition, inputPath, message) => {
      await expect(
        fileManager.preflightReference(inputPath, 1, allowedImages)
      ).rejects.toMatchObject({
        name: 'SecurityError',
        message,
      })
    })

    it('rejects an unsupported extension even when PNG is permitted', async () => {
      await fs.mkdir(testOutputDir, { recursive: true })
      const inputPath = path.join(testOutputDir, 'input.txt')
      await fs.writeFile(inputPath, imageFixture('png'))
      await expect(fileManager.preflightReference(inputPath, 1, allowedImages)).rejects.toThrow(
        'unsupported format'
      )
    })

    it('accepts the exact size limit during preflight and rejects one more byte', async () => {
      await fs.mkdir(testOutputDir, { recursive: true })
      const inputPath = path.join(testOutputDir, 'size.png')
      await fs.writeFile(inputPath, Buffer.alloc(MAX_IMAGE_SIZE))
      await expect(
        fileManager.preflightReference(inputPath, 1, allowedImages)
      ).resolves.toMatchObject({
        byteLength: MAX_IMAGE_SIZE,
      })
      await fs.appendFile(inputPath, Buffer.alloc(1))
      await expect(
        fileManager.preflightReference(inputPath, 1, allowedImages)
      ).rejects.toMatchObject({
        code: 'INPUT_LIMIT',
      })
    })
    it('rejects a directory that carries an image extension', async () => {
      const directoryPath = path.join(testOutputDir, 'non-regular.png')
      await fs.mkdir(directoryPath, { recursive: true })

      await expect(
        fileManager.preflightReference(directoryPath, 1, allowedImages)
      ).rejects.toMatchObject({
        name: 'ReferenceInputError',
        message: expect.stringContaining('must be a regular file'),
      })
    })

    // Windows does not provide POSIX named FIFOs.
    it.skipIf(process.platform === 'win32')(
      'rejects a named pipe without waiting for a writer',
      async () => {
        const fifoPath = path.join(testOutputDir, 'named-pipe.png')
        await fs.mkdir(testOutputDir, { recursive: true })
        await new Promise<void>((resolve, reject) => {
          execFile('/usr/bin/mkfifo', [fifoPath], (error) => (error ? reject(error) : resolve()))
        })

        const read = fileManager.preflightReference(fifoPath, 1, allowedImages).then(
          () => 'resolved' as const,
          (error: unknown) => error
        )
        let deadlineTimer: ReturnType<typeof setTimeout> | undefined
        const outcome = await Promise.race([
          read,
          new Promise<'deadline'>((resolve) => {
            deadlineTimer = setTimeout(() => resolve('deadline'), 500)
          }),
        ])
        clearTimeout(deadlineTimer)
        if (outcome === 'deadline') {
          // Unblock a reader that opened in blocking mode so the test cannot hang.
          await fs.writeFile(fifoPath, 'unblock').catch(() => undefined)
          await read
        }

        expect(outcome).toBeInstanceOf(InputValidationError)
        expect(outcome).toMatchObject({
          message: expect.stringContaining('must be a regular file'),
        })
      }
    )
  })

  it('publishes a valid image and creates missing output directories', async () => {
    const png = imageFixture('png')
    const plan = fileManager.createOutputPlan({
      outputDir: path.join(testOutputDir, 'nested', 'deep'),
      fileName: 'test.png',
      outputFormat: 'png',
      provider: 'test',
      model: 'test-model',
    })
    const target = plan.targets['image/png']
    if (!target) {
      throw new Error('Missing output target')
    }
    await fileManager.publishImage(plan, png, target.filePath, {
      signal: new AbortController().signal,
      maxImageBytes: png.length,
      provider: 'test',
      model: 'test-model',
      processingTime: 0,
    })
    expect(await fs.readFile(target.filePath)).toEqual(png)
  })
  describe('generateFileName', () => {
    it.each([
      [undefined, 'png'],
      ['image/jpeg', 'jpg'],
    ] as const)('uses the expected extension for MIME type %s', (mimeType, extension) => {
      expect(fileManager.generateFileName(mimeType)).toMatch(
        new RegExp(`^image-\\d{13}-[0-9a-f]{8}\\.${extension}$`)
      )
    })
  })

  describe('reference descriptors', () => {
    const png = imageFixture('png')
    const pngAlpha = imageFixture('png-alpha')
    const allowed = ['image/png', 'image/jpeg', 'image/webp'] as const

    it('preflights metadata without reading bytes, then reads the admitted reference', async () => {
      await fs.mkdir(testOutputDir, { recursive: true })
      const inputPath = path.join(testOutputDir, 'reference.png')
      await fs.writeFile(inputPath, png)

      const descriptor = await fileManager.preflightReference(inputPath, 1, allowed)
      expect(descriptor.inputIndex).toBe(1)
      expect(descriptor.byteLength).toBe(png.length)
      expect(descriptor.absolutePath).toBe(await fs.realpath(inputPath))
      expect(descriptor.identity).toContain(`:${png.length}`)

      const loaded = await fileManager.readAdmittedReference(descriptor)
      expect(loaded.data.equals(png)).toBe(true)
      expect(loaded.mimeType).toBe('image/png')
      expect(loaded.hasAlpha).toBe(false)
    })

    it('reports alpha for a PNG reference with an alpha channel', async () => {
      await fs.mkdir(testOutputDir, { recursive: true })
      const inputPath = path.join(testOutputDir, 'reference-alpha.png')
      await fs.writeFile(inputPath, pngAlpha)
      const descriptor = await fileManager.preflightReference(inputPath, 1, allowed)
      const loaded = await fileManager.readAdmittedReference(descriptor)
      expect(loaded.hasAlpha).toBe(true)
    })

    it('closes the handle when the request is cancelled during a read', async () => {
      await fs.mkdir(testOutputDir, { recursive: true })
      const inputPath = path.join(testOutputDir, 'reference.png')
      await fs.writeFile(inputPath, png)
      const descriptor = await fileManager.preflightReference(inputPath, 1, allowed)
      const controller = new AbortController()
      const cause = new Error('request cancelled')
      const handle = await fs.open(inputPath)
      const close = vi.spyOn(handle, 'close')
      const read = vi.spyOn(handle, 'read').mockImplementationOnce(async () => {
        controller.abort(cause)
        return { bytesRead: 0, buffer: Buffer.alloc(0) }
      })
      inputFileSystem.open.mockResolvedValueOnce(handle)
      await expect(fileManager.readAdmittedReference(descriptor, controller.signal)).rejects.toBe(
        cause
      )
      expect(read).toHaveBeenCalledOnce()
      expect(close).toHaveBeenCalledOnce()
    })

    it('rejects a short read even if the bytes read form a complete image', async () => {
      await fs.mkdir(testOutputDir, { recursive: true })
      const inputPath = path.join(testOutputDir, 'reference.png')
      await fs.writeFile(inputPath, Buffer.concat([png, Buffer.alloc(1)]))
      const descriptor = await fileManager.preflightReference(inputPath, 1, allowed)
      const handle = await fs.open(inputPath)
      const read = handle.read.bind(handle)
      vi.spyOn(handle, 'read')
        .mockImplementationOnce(async (buffer) => read(buffer, 0, png.length, 0))
        .mockResolvedValueOnce({ bytesRead: 0, buffer: Buffer.alloc(0) })
      inputFileSystem.open.mockResolvedValueOnce(handle)
      await expect(fileManager.readAdmittedReference(descriptor)).rejects.toThrow(
        'changed during the request'
      )
    })

    it('rejects a descriptor whose file was replaced before the admitted read', async () => {
      await fs.mkdir(testOutputDir, { recursive: true })
      const inputPath = path.join(testOutputDir, 'reference.png')
      await fs.writeFile(inputPath, png)
      const descriptor = await fileManager.preflightReference(inputPath, 1, allowed)
      await fs.writeFile(inputPath, imageFixture('jpeg'))

      await expect(fileManager.readAdmittedReference(descriptor)).rejects.toMatchObject({
        name: 'ReferenceInputError',
        message: expect.stringContaining('changed during the request'),
      })
    })

    it('rejects a descriptor whose extension is not permitted by the operation', async () => {
      await fs.mkdir(testOutputDir, { recursive: true })
      const inputPath = path.join(testOutputDir, 'reference.webp')
      await fs.writeFile(inputPath, imageFixture('webp'))
      await expect(
        fileManager.preflightReference(inputPath, 2, ['image/png', 'image/jpeg'])
      ).rejects.toMatchObject({ name: 'ReferenceInputError' })
    })

    it('rejects an admitted reference whose bytes are a truncated container', async () => {
      await fs.mkdir(testOutputDir, { recursive: true })
      const inputPath = path.join(testOutputDir, 'truncated.png')
      await fs.writeFile(inputPath, truncatedImageFixture('png'))
      const descriptor = await fileManager.preflightReference(inputPath, 1, allowed)
      await expect(fileManager.readAdmittedReference(descriptor)).rejects.toMatchObject({
        name: 'ReferenceInputError',
        message: expect.stringContaining('image is invalid or incomplete'),
      })
    })
  })
})
