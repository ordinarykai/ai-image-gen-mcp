import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { imageFixture } from '../../tests/helpers/imageFixtures.js'
import { parseToolPayload } from '../../tests/helpers/inspect.js'
import type { OutputTarget } from '../../types/image.js'
import { createOutputPlan, publishImage } from '../fileManager.js'

function pngTarget(plan: ReturnType<typeof createOutputPlan>): OutputTarget {
  const target = plan.targets['image/png']
  if (!target) {
    throw new Error('Expected an image/png target')
  }
  return target
}

describe('planned image publication', () => {
  it('preflights supported MIME targets with sanitized names and file URIs', async () => {
    const root = await mkdtemp(join(tmpdir(), 'image-output-plan-'))
    try {
      const plan = createOutputPlan({
        outputDir: join(root, 'nested'),
        fileName: '../Poster.PNG',
        provider: 'openai',
        model: 'flare',
      })
      expect(plan.targets['image/png']?.fileName).toBe('Poster.png')
      expect(plan.targets['image/jpeg']?.fileName).toBe('Poster.jpg')
      expect(plan.targets['image/webp']?.fileName).toBe('Poster.webp')
      expect(plan.targets['image/png']?.fileUri).toMatch(/^file:/u)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('commits only a validated image and replaces regular files atomically', async () => {
    const root = await mkdtemp(join(tmpdir(), 'image-output-commit-'))
    try {
      const plan = createOutputPlan({
        outputDir: root,
        fileName: 'cover.png',
        provider: 'gemini',
        model: 'nano',
      })
      const target = pngTarget(plan)
      await writeFile(target.filePath, 'previous')
      const result = await publishImage(plan, imageFixture('png'), target.filePath, {
        signal: new AbortController().signal,
        maxImageBytes: 1000,
        provider: 'gemini',
        model: 'nano',
        processingTime: 1,
      })
      expect(result.isError).toBe(false)
      expect(parseToolPayload(result)).toEqual({
        resource: { uri: target.fileUri, name: target.fileName, mimeType: target.mimeType },
        metadata: { provider: 'gemini', model: 'nano', processingTime: 1 },
      })
      expect(await readFile(target.filePath)).toEqual(imageFixture('png'))
      expect((await readdir(root)).filter((name) => name.endsWith('.tmp'))).toEqual([])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('leaves an existing image intact when validation or cancellation fails', async () => {
    const root = await mkdtemp(join(tmpdir(), 'image-output-reject-'))
    try {
      const plan = createOutputPlan({
        outputDir: root,
        fileName: 'cover.png',
        provider: 'openai',
        model: 'flare',
      })
      const target = pngTarget(plan)
      await writeFile(target.filePath, 'previous')
      await expect(
        publishImage(plan, imageFixture('jpeg'), target.filePath, {
          signal: new AbortController().signal,
          maxImageBytes: 1000,
          provider: 'openai',
          model: 'flare',
          processingTime: 1,
        })
      ).rejects.toThrow()
      const controller = new AbortController()
      controller.abort()
      await expect(
        publishImage(plan, imageFixture('png'), target.filePath, {
          signal: controller.signal,
          maxImageBytes: 1000,
          provider: 'openai',
          model: 'flare',
          processingTime: 1,
        })
      ).rejects.toThrow()
      expect(await readFile(target.filePath, 'utf8')).toBe('previous')
      expect((await readdir(root)).filter((name) => name.endsWith('.tmp'))).toEqual([])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform === 'win32')('does not overwrite a symlink destination', async () => {
    const root = await mkdtemp(join(tmpdir(), 'image-output-link-'))
    try {
      const plan = createOutputPlan({
        outputDir: root,
        fileName: 'cover.png',
        provider: 'openai',
        model: 'flare',
      })
      const target = pngTarget(plan)
      const realPath = join(root, 'real.png')
      await writeFile(realPath, 'previous')
      await symlink(realPath, target.filePath)
      await expect(
        publishImage(plan, imageFixture('png'), target.filePath, {
          signal: new AbortController().signal,
          maxImageBytes: 1000,
          provider: 'openai',
          model: 'flare',
          processingTime: 1,
        })
      ).rejects.toMatchObject({ code: 'FILE_WRITE_FAILED' })
      expect(await readFile(realPath, 'utf8')).toBe('previous')
      expect((await readdir(root)).filter((name) => name.endsWith('.tmp'))).toEqual([])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('requires the output target to belong to its plan', async () => {
    const root = await mkdtemp(join(tmpdir(), 'image-output-membership-'))
    try {
      const plan = createOutputPlan({
        outputDir: root,
        fileName: 'cover.png',
        provider: 'openai',
        model: 'flare',
      })
      await mkdir(join(root, 'other'))
      await expect(
        publishImage(plan, imageFixture('png'), join(root, 'other', 'escape.png'), {
          signal: new AbortController().signal,
          maxImageBytes: 1000,
          provider: 'openai',
          model: 'flare',
          processingTime: 1,
        })
      ).rejects.toThrow()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('rejects an existing directory before starting image work', async () => {
    const root = await mkdtemp(join(tmpdir(), 'image-output-directory-'))
    try {
      const filePath = join(root, 'cover.png')
      await mkdir(filePath)
      expect(() =>
        createOutputPlan({
          outputDir: root,
          fileName: 'cover.png',
          provider: 'openai',
          model: 'flare',
        })
      ).toThrow(expect.objectContaining({ code: 'FILE_WRITE_FAILED' }))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
