import { createServer } from 'node:http'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createImageProviderRegistry } from '../../../server/imageProviderRegistry.js'
import { imageFixture } from '../../../tests/helpers/imageFixtures.js'
import {
  expectArray,
  expectRecord,
  parseJsonObject,
  readPath,
} from '../../../tests/helpers/inspect.js'
import type { NormalizedImage } from '../../../types/image.js'
import { unwrapOrThrow } from '../../../types/result.js'

const png = imageFixture('png')
const pngAlpha = imageFixture('png-alpha')

interface Capture {
  path: string | undefined
  apiKey: string | undefined
  body: Record<string, unknown>
}

describe('Gemini REST image contract', () => {
  const calls: Capture[] = []
  let response: unknown
  let status: number
  const upstream = createServer((request, reply) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => {
      chunks.push(chunk)
    })
    request.on('end', () => {
      const apiKey = request.headers['x-goog-api-key']
      calls.push({
        path: request.url,
        apiKey: typeof apiKey === 'string' ? apiKey : undefined,
        body: parseJsonObject(Buffer.concat(chunks).toString('utf8')),
      })
      reply.writeHead(status, { 'Content-Type': 'application/json', Location: '/redirect' })
      reply.end(JSON.stringify(response))
    })
  })
  let endpoint: string

  beforeEach(async () => {
    calls.length = 0
    status = 200
    response = {
      candidates: [
        {
          content: {
            parts: [{ inlineData: { data: png.toString('base64'), mimeType: 'image/png' } }],
          },
          finishReason: 'STOP',
        },
      ],
      modelVersion: 'gemini-nano-banana-3',
    }
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
    const address = upstream.address()
    if (!address || typeof address === 'string') {
      throw new Error('No local HTTP address')
    }
    endpoint = `http://127.0.0.1:${address.port}`
  })

  afterEach(async () => {
    await new Promise<void>((resolve) => upstream.close(() => resolve()))
  })

  interface RunOptions {
    model?: string
    thinking?: string
    format?: 'png' | 'jpeg'
    search?: boolean
    transparent?: boolean
    aspectRatio?: string
  }

  async function run(
    operation: 'generate' | 'edit',
    options: RunOptions = {},
    refs: { data: Buffer; mimeType: 'image/png' | 'image/jpeg' | 'image/webp' }[] = []
  ): Promise<NormalizedImage> {
    const { geminiImageProvider } = await import('../capabilities.js')
    const binding = createImageProviderRegistry([geminiImageProvider]).bind({
      IMAGE_PROVIDER: 'gemini',
      IMAGE_MODEL: options.model ?? 'gemini-nano-banana-3',
      IMAGE_API_KEY: 'test-gemini-key',
      IMAGE_API_BASE_URL: endpoint,
      ...(options.thinking && { GEMINI_THINKING_LEVEL: options.thinking }),
    })
    const request = {
      prompt: '  Keep "春日限定"  ',
      ...(operation === 'edit' && { inputImagePaths: refs.map((_, index) => `/tmp/${index}.png`) }),
      ...(options.format && { outputFormat: options.format }),
      ...(options.search && { useGoogleSearch: true }),
      ...(options.transparent && { transparentBackground: true }),
      ...(options.aspectRatio && { aspectRatio: options.aspectRatio }),
    }
    const nativeParams = unwrapOrThrow(
      binding.preflight({
        request,
        operation,
        referenceByteLengths: refs.map((item) => item.data.length),
      })
    )
    return binding.execute({
      prompt: request.prompt,
      operation,
      nativeParams,
      references: refs,
      output: { directory: '.', targets: {} },
      signal: AbortSignal.timeout(5000),
    })
  }

  it('sends the bound model, native fields, and API key to v1beta', async () => {
    expect(
      await run('generate', { thinking: 'high', format: 'png', search: true, transparent: true })
    ).toEqual({ data: png, mimeType: 'image/png' })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.path).toBe('/v1beta/models/gemini-nano-banana-3:generateContent')
    expect(calls[0]?.apiKey).toBe('test-gemini-key')
    const body = expectRecord(calls[0]?.body, 'request body')
    const config = expectRecord(readPath(body, 'generationConfig'), 'generationConfig')
    expect(config['responseModalities']).toEqual(['IMAGE'])
    expect(readPath(config, 'thinkingConfig', 'thinkingLevel')).toBe('HIGH')
    expect(readPath(config, 'imageConfig', 'background')).toBe('TRANSPARENT')
    expect(readPath(config, 'imageConfig', 'imageSize')).toBe('1K')
    expect(readPath(config, 'responseFormat', 'image')).toEqual({
      mimeType: 'IMAGE_PNG',
      delivery: 'INLINE',
    })
    expect(readPath(body, 'tools')).toEqual([
      { googleSearch: { searchTypes: { webSearch: {}, imageSearch: {} } } },
    ])
  })

  it('keeps references in order before the prompt and preserves the original text', async () => {
    await run('edit', {}, [
      { data: png, mimeType: 'image/png' },
      { data: pngAlpha, mimeType: 'image/png' },
    ])
    const contents = expectArray(readPath(calls[0]?.body, 'contents'), 'contents')
    const parts = expectArray(readPath(contents[0], 'parts'), 'parts')
    expect(parts.slice(0, 2)).toEqual([
      { inlineData: { data: png.toString('base64'), mimeType: 'image/png' } },
      { inlineData: { data: pngAlpha.toString('base64'), mimeType: 'image/png' } },
    ])
    expect(parts[2]).toEqual({ text: '  Keep "春日限定"  ' })
  })

  it('classifies HTTP status without following redirects', async () => {
    status = 401
    await expect(run('generate')).rejects.toMatchObject({ code: 'UPSTREAM_AUTH' })
    expect(calls).toHaveLength(1)
  })

  it('rejects a blocked response without publishing bytes', async () => {
    response = { promptFeedback: { blockReason: 'SAFETY' } }
    await expect(run('generate')).rejects.toMatchObject({ code: 'UPSTREAM_RESPONSE' })
  })

  it('binds all five current models without a profile', async () => {
    const { geminiImageProvider } = await import('../capabilities.js')
    const registry = createImageProviderRegistry([geminiImageProvider])
    for (const model of [
      'gemini-nano-banana-3',
      'gemini-3-pro-image',
      'gemini-3.1-flash-image',
      'gemini-nano-banana-2.1',
      'gemini-2.5-flash-image',
    ]) {
      const binding = registry.bind({
        IMAGE_PROVIDER: 'gemini',
        IMAGE_MODEL: model,
        IMAGE_API_KEY: 'test-gemini-key',
      })
      expect(binding.config.capabilityProfile).toBe(model)
    }
  })

  it('omits thinkingConfig and search tools for 2.5 Flash Image', async () => {
    await run('generate', { model: 'gemini-2.5-flash-image' })
    const body = expectRecord(calls[0]?.body, 'request body')
    const config = expectRecord(readPath(body, 'generationConfig'), 'generationConfig')
    expect(config['thinkingConfig']).toBeUndefined()
    expect(readPath(config, 'imageConfig', 'imageSize')).toBe('1K')
    expect(body['tools']).toBeUndefined()
  })

  it('accepts panoramic ratios on 3.1 Flash Image but not on 2.5 Flash Image', async () => {
    const { geminiImageProvider } = await import('../capabilities.js')
    const registry = createImageProviderRegistry([geminiImageProvider])
    const base = {
      IMAGE_PROVIDER: 'gemini',
      IMAGE_API_KEY: 'test-gemini-key',
      IMAGE_API_BASE_URL: endpoint,
    }
    const flash31 = registry.bind({ ...base, IMAGE_MODEL: 'gemini-3.1-flash-image' })
    expect(
      flash31.preflight({
        request: { prompt: 'p', aspectRatio: '1:8' },
        operation: 'generate',
        referenceByteLengths: [],
      }).success
    ).toBe(true)
    const flash25 = registry.bind({ ...base, IMAGE_MODEL: 'gemini-2.5-flash-image' })
    expect(
      flash25.preflight({
        request: { prompt: 'p', aspectRatio: '1:8' },
        operation: 'generate',
        referenceByteLengths: [],
      }).success
    ).toBe(false)
  })
})
