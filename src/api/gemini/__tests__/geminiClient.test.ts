import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createImageProviderRegistry } from '../../../server/imageProviderRegistry.js'
import { MCPServerImpl } from '../../../server/mcpServer.js'
import { imageFixture } from '../../../tests/helpers/imageFixtures.js'
import {
  expectArray,
  expectRecord,
  parseJsonObject,
  parseToolPayload,
  readPath,
} from '../../../tests/helpers/inspect.js'
import type { NormalizedImage } from '../../../types/image.js'
import { unwrapOrThrow } from '../../../types/result.js'
import { geminiImageProvider } from '../capabilities.js'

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
    imageSize?: string
    aspectRatio?: string
    maxRequestBodyBytes?: number
  }

  async function run(
    operation: 'generate' | 'edit',
    options: RunOptions = {},
    refs: { data: Buffer; mimeType: 'image/png' | 'image/jpeg' | 'image/webp' }[] = []
  ): Promise<NormalizedImage> {
    const model = options.model ?? 'gemini-nano-banana-3'
    const capabilities = geminiImageProvider.models.get(model)
    if (!capabilities) {
      throw new Error('Missing Gemini capabilities')
    }
    const provider =
      options.maxRequestBodyBytes === undefined
        ? geminiImageProvider
        : {
            ...geminiImageProvider,
            models: new Map([
              [
                model,
                {
                  ...capabilities,
                  limits: {
                    ...capabilities.limits,
                    maxRequestBodyBytes: options.maxRequestBodyBytes,
                  },
                },
              ],
            ]),
          }
    const binding = createImageProviderRegistry([provider]).bind({
      IMAGE_PROVIDER: 'gemini',
      IMAGE_MODEL: model,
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
      ...(options.imageSize && { imageSize: options.imageSize }),
      ...(options.aspectRatio && { aspectRatio: options.aspectRatio }),
    }
    const nativeParams = unwrapOrThrow(
      binding.preflight({
        request,
        operation,
        references: refs.map(({ data, mimeType }) => ({ byteLength: data.length, mimeType })),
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
    response = {
      candidates: [
        candidate({
          inlineData: {
            mimeType: 'image/png',
            data: pngAlpha.toString('base64'),
          },
        }),
      ],
    }
    expect(
      await run('generate', { thinking: 'high', format: 'png', search: true, transparent: true })
    ).toEqual({ data: pngAlpha, mimeType: 'image/png' })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.path).toBe('/v1beta/models/gemini-nano-banana-3:generateContent')
    expect(calls[0]?.apiKey).toBe('test-gemini-key')
    const body = expectRecord(calls[0]?.body, 'request body')
    const config = expectRecord(readPath(body, 'generationConfig'), 'generationConfig')
    expect(config['responseModalities']).toEqual(['IMAGE'])
    expect(readPath(config, 'thinkingConfig', 'thinkingLevel')).toBe('HIGH')
    expect(config['imageConfig']).toEqual({ background: 'TRANSPARENT' })
    expect(readPath(config, 'responseFormat', 'image')).toEqual({
      mimeType: 'IMAGE_PNG',
      delivery: 'INLINE',
    })
    expect(readPath(body, 'tools')).toEqual([
      { googleSearch: { searchTypes: { webSearch: {}, imageSearch: {} } } },
    ])
  })

  it.each([
    [{}, undefined],
    [{ imageSize: '1K' }, { imageSize: '1K' }],
    [{ aspectRatio: '16:9' }, { aspectRatio: '16:9' }],
  ])('sends only explicit image config fields for %j', async (options, expected) => {
    await run('generate', options)
    const config = expectRecord(readPath(calls[0]?.body, 'generationConfig'), 'generationConfig')
    expect(config['imageConfig']).toEqual(expected)
  })

  it('rejects an explicit size outside the bound model capability', async () => {
    await expect(
      run('generate', { model: 'gemini-2.5-flash-image', imageSize: '2K' })
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPTION' })
    expect(calls).toEqual([])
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

  it('allows the exact UTF-8 body limit and rejects one byte less without an HTTP call', async () => {
    const refs = [
      { data: png, mimeType: 'image/png' },
      { data: imageFixture('jpeg'), mimeType: 'image/jpeg' },
    ] as const
    const options = { search: true, format: 'png', thinking: 'high', aspectRatio: '1:1' } as const
    await run('edit', options, [...refs])
    const maxRequestBodyBytes = Buffer.byteLength(JSON.stringify(calls[0]?.body), 'utf8')
    await run('edit', { ...options, maxRequestBodyBytes }, [...refs])
    await expect(
      run('edit', { ...options, maxRequestBodyBytes: maxRequestBodyBytes - 1 }, [...refs])
    ).rejects.toMatchObject({ code: 'INPUT_LIMIT' })
    expect(calls).toHaveLength(2)
  })

  it('does not let a larger model limit override the Gemini body ceiling', async () => {
    const refs = [
      { data: Buffer.alloc(7_500_000), mimeType: 'image/png' },
      { data: Buffer.alloc(7_500_000), mimeType: 'image/png' },
    ] as const
    await expect(run('edit', { maxRequestBodyBytes: 21_000_000 }, [...refs])).rejects.toMatchObject(
      { code: 'INPUT_LIMIT' }
    )
    expect(calls).toEqual([])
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

  const inline = { inlineData: { data: png.toString('base64'), mimeType: 'image/png' } }
  const candidate = (...parts: unknown[]): object => ({ content: { parts } })

  it.each([
    ['no image', [candidate({ text: 'no image' })], png.length],
    ['two images in a candidate', [candidate(inline, inline)], png.length],
    ['two image candidates', [candidate(inline), candidate(inline)], png.length],
    [
      'noncanonical Base64',
      [candidate({ inlineData: { ...inline.inlineData, data: `!${inline.inlineData.data}` } })],
      png.length,
    ],
    ['oversized decoded bytes', [candidate(inline)], png.length - 1],
    [
      'mismatched MIME',
      [candidate({ inlineData: { ...inline.inlineData, mimeType: 'image/jpeg' } })],
      png.length,
    ],
  ])('rejects %s without publishing a file', async (_case, candidates, maxImageBytes) => {
    response = { candidates }
    const model = 'gemini-nano-banana-3'
    const capabilities = geminiImageProvider.models.get(model)
    if (!capabilities) {
      throw new Error('Missing Gemini capabilities')
    }
    const outputDir = await mkdtemp(join(tmpdir(), 'gemini-response-'))
    try {
      const registry = createImageProviderRegistry([
        {
          ...geminiImageProvider,
          models: new Map([
            [model, { ...capabilities, limits: { ...capabilities.limits, maxImageBytes } }],
          ]),
        },
      ])
      const binding = registry.bind({
        IMAGE_PROVIDER: 'gemini',
        IMAGE_MODEL: model,
        IMAGE_API_KEY: 'test-gemini-key',
        IMAGE_API_BASE_URL: endpoint,
        IMAGE_OUTPUT_DIR: outputDir,
      })
      const result = await new MCPServerImpl({}, binding, registry).callTool('generate_image', {
        prompt: 'test',
      })
      expect(result.isError).toBe(true)
      expect(readPath(parseToolPayload(result), 'error', 'code')).toBe('UPSTREAM_RESPONSE')
      expect(await readdir(outputDir)).toEqual([])
    } finally {
      await rm(outputDir, { recursive: true, force: true })
    }
  })

  it('binds all five current models without a profile', async () => {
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
    expect(config['imageConfig']).toBeUndefined()
    expect(body['tools']).toBeUndefined()
  })

  it('accepts panoramic ratios on 3.1 Flash Image but not on 2.5 Flash Image', async () => {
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
        references: [],
      }).success
    ).toBe(true)
    const flash25 = registry.bind({ ...base, IMAGE_MODEL: 'gemini-2.5-flash-image' })
    expect(
      flash25.preflight({
        request: { prompt: 'p', aspectRatio: '1:8' },
        operation: 'generate',
        references: [],
      }).success
    ).toBe(false)
  })
})
