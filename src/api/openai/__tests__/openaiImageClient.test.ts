import { createServer } from 'node:http'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createImageProviderRegistry } from '../../../server/imageProviderRegistry.js'
import { imageFixture } from '../../../tests/helpers/imageFixtures.js'
import { parseJsonObject } from '../../../tests/helpers/inspect.js'
import type { NormalizedImage } from '../../../types/image.js'
import type { GenerateImageRequest } from '../../../types/mcp.js'
import { unwrapOrThrow } from '../../../types/result.js'

const png = imageFixture('png')
const jpeg = imageFixture('jpeg')
const config = {
  IMAGE_MODEL: 'relay-image-v2',
  IMAGE_MODEL_PROFILE: 'gpt-image-2.6-flare',
  IMAGE_API_KEY: 'test-openai-key',
}

describe('OpenAI generation adapter HTTP contract', () => {
  const calls: { method?: string; path?: string; authorization?: string; body: unknown }[] = []
  let response: unknown
  let status: number
  let endpoint: string
  const upstream = createServer((request, reply) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      calls.push({
        method: request.method,
        path: request.url,
        authorization: request.headers.authorization,
        body: parseJsonObject(Buffer.concat(chunks).toString('utf8')),
      })
      reply.writeHead(status, { 'Content-Type': 'application/json', Location: '/redirected' })
      reply.end(JSON.stringify(response))
    })
  })

  beforeEach(async () => {
    calls.length = 0
    response = { data: [{ b64_json: png.toString('base64') }] }
    status = 200
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
    const address = upstream.address()
    if (!address || typeof address === 'string') {
      throw new Error('Could not start loopback HTTP fixture')
    }
    endpoint = `http://127.0.0.1:${address.port}/custom/v1`
  })

  afterEach(async () => {
    await new Promise<void>((resolve) => upstream.close(() => resolve()))
  })

  async function bind(
    overrides: NodeJS.ProcessEnv = {}
  ): Promise<ReturnType<ReturnType<typeof createImageProviderRegistry>['bind']>> {
    const { openAIImageProvider } = await import('../capabilities.js')
    return createImageProviderRegistry([openAIImageProvider]).bind({
      ...config,
      IMAGE_API_BASE_URL: endpoint,
      ...overrides,
    })
  }

  async function generate(
    request: GenerateImageRequest,
    env?: NodeJS.ProcessEnv
  ): Promise<NormalizedImage> {
    const binding = await bind(env)
    const operation = 'generate'
    const nativeParams = unwrapOrThrow(binding.preflight({ request, operation, references: [] }))
    return binding.execute({
      prompt: request.prompt,
      operation,
      nativeParams,
      references: [],
      output: { directory: '.', targets: {} },
      signal: AbortSignal.timeout(5000),
    })
  }

  it.each([undefined, 'auto', 'low', 'medium', 'high', 'xhigh', 'max'])(
    'sends native quality %s and the original gateway alias',
    async (quality) => {
      const prompt = '  Keep the text "春日限定"  '
      expect(await generate({ prompt }, { OPENAI_IMAGE_QUALITY: quality })).toEqual({
        data: png,
        mimeType: 'image/png',
      })
      expect(calls).toEqual([
        {
          method: 'POST',
          path: '/custom/v1/images/generations',
          authorization: 'Bearer test-openai-key',
          body: {
            prompt,
            model: 'relay-image-v2',
            quality: quality ?? 'auto',
            size: '1024x1024',
            n: 1,
            output_format: 'png',
          },
        },
      ])
    }
  )

  it.each(['', 'balanced', 'MAX'])('rejects native quality %j locally', async (quality) => {
    await expect(bind({ OPENAI_IMAGE_QUALITY: quality })).rejects.toThrow('OPENAI_IMAGE_QUALITY')
    expect(calls).toHaveLength(0)
  })

  it('sends transparent output and the selected aspect ratio with Sunburst', async () => {
    response = { data: [{ b64_json: imageFixture('png-alpha').toString('base64') }] }
    await generate(
      { prompt: 'icon', aspectRatio: '16:9', transparentBackground: true },
      { IMAGE_MODEL: 'gpt-image-2.6-sunburst', IMAGE_MODEL_PROFILE: undefined }
    )
    expect(calls[0]?.body).toMatchObject({
      model: 'gpt-image-2.6-sunburst',
      size: '1536x864',
      background: 'transparent',
      output_format: 'png',
    })
  })

  it('normalizes a requested JPEG', async () => {
    response = { data: [{ b64_json: jpeg.toString('base64') }] }
    await expect(generate({ prompt: 'photo', outputFormat: 'jpeg' })).resolves.toEqual({
      data: jpeg,
      mimeType: 'image/jpeg',
    })
    expect(calls[0]?.body).toMatchObject({ output_format: 'jpeg' })
  })

  it.each([
    { data: [] },
    { data: [{ b64_json: 'broken' }] },
    { data: [{ b64_json: jpeg.toString('base64') }] },
    { data: Array(2).fill({ b64_json: png.toString('base64') }) },
  ])('requires one well-formed image in the requested format', async (payload) => {
    response = payload
    await expect(generate({ prompt: 'photo' })).rejects.toMatchObject({ code: 'UPSTREAM_RESPONSE' })
  })

  it.each([
    [302, 'UPSTREAM_FAILURE'],
    [401, 'UPSTREAM_AUTH'],
    [429, 'UPSTREAM_RATE_LIMIT'],
    [503, 'UPSTREAM_FAILURE'],
  ])('classifies HTTP %i without redirects or retries', async (httpStatus, code) => {
    status = httpStatus
    await expect(generate({ prompt: 'photo' })).rejects.toMatchObject({ code })
    expect(calls).toHaveLength(1)
  })
})

describe('OpenAI editing adapter HTTP contract', () => {
  interface EditCall {
    path: string | undefined
    authorization: string | undefined
    parts: {
      name: string | undefined
      filename: string | undefined
      type: string | undefined
      text: string
    }[]
  }
  const calls: EditCall[] = []
  let response: unknown
  const upstream = createServer(async (request, reply) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) {
      chunks.push(Buffer.from(chunk))
    }
    const raw = Buffer.concat(chunks).toString('latin1')
    const boundary = /boundary=(.+)$/mu.exec(request.headers['content-type'] ?? '')?.[1]?.trim()
    const parts: EditCall['parts'] = []
    if (boundary) {
      for (const block of raw.split(`--${boundary}`)) {
        if (!block.includes('Content-Disposition')) {
          continue
        }
        const header = /Content-Disposition:\s*form-data;\s*([^\r\n]+)/iu.exec(block)?.[1] ?? ''
        const name = /name="([^"]+)"/iu.exec(header)?.[1]
        const filename = /filename="([^"]+)"/iu.exec(header)?.[1]
        const type = /Content-Type:\s*([^\r\n]+)/iu.exec(block)?.[1]?.trim()
        const text = block.slice(block.indexOf('\r\n\r\n') + 4).replace(/\r\n$/u, '')
        parts.push({ name, filename, type, text })
      }
    }
    calls.push({ path: request.url, authorization: request.headers.authorization, parts })
    reply.writeHead(200, { 'Content-Type': 'application/json' })
    reply.end(JSON.stringify(response))
  })
  let endpoint: string

  beforeEach(async () => {
    calls.length = 0
    response = { data: [{ b64_json: png.toString('base64') }] }
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
    const address = upstream.address()
    if (!address || typeof address === 'string') {
      throw new Error('Could not start loopback HTTP')
    }
    endpoint = `http://127.0.0.1:${address.port}/custom/v1`
  })

  afterEach(async () => {
    await new Promise<void>((resolve) => upstream.close(() => resolve()))
  })

  it('sends ordered multipart references to the edits endpoint', async () => {
    const first = png
    const second = jpeg
    const { openAIImageProvider } = await import('../capabilities.js')
    const binding = createImageProviderRegistry([openAIImageProvider]).bind({
      IMAGE_MODEL: 'gpt-image-2.6-flare',
      IMAGE_API_KEY: 'test-openai-key',
      IMAGE_API_BASE_URL: endpoint,
    })
    const request = { prompt: 'Edit in order', inputImagePaths: ['/a.png', '/b.jpg'] }
    const nativeParams = unwrapOrThrow(
      binding.preflight({
        request,
        operation: 'edit',
        references: [
          { byteLength: first.length, mimeType: 'image/png' },
          { byteLength: second.length, mimeType: 'image/jpeg' },
        ],
      })
    )
    await binding.execute({
      prompt: request.prompt,
      operation: 'edit',
      nativeParams,
      references: [
        { data: first, mimeType: 'image/png' },
        { data: second, mimeType: 'image/jpeg' },
      ],
      output: { directory: '.', targets: {} },
      signal: AbortSignal.timeout(5000),
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.path).toBe('/custom/v1/images/edits')
    expect(calls[0]?.authorization).toBe('Bearer test-openai-key')
    const files = calls[0]?.parts.filter((part) => part.filename) ?? []
    expect(files.map((part) => part.filename)).toEqual(['input-1.png', 'input-2.jpg'])
    expect(files.map((part) => part.type)).toEqual(['image/png', 'image/jpeg'])
    expect(calls[0]?.parts.some((part) => part.text === 'Edit in order')).toBe(true)
  })

  it('passes the abort signal to the edits endpoint', async () => {
    const controller = new AbortController()
    controller.abort()
    const { openAIImageProvider } = await import('../capabilities.js')
    const binding = createImageProviderRegistry([openAIImageProvider]).bind({
      IMAGE_MODEL: 'gpt-image-2.6-flare',
      IMAGE_API_KEY: 'test-openai-key',
      IMAGE_API_BASE_URL: endpoint,
    })
    const nativeParams = unwrapOrThrow(
      binding.preflight({
        request: { prompt: 'Edit', inputImagePaths: ['/a.png'] },
        operation: 'edit',
        references: [{ byteLength: png.length, mimeType: 'image/png' }],
      })
    )
    await expect(
      binding.execute({
        prompt: 'Edit',
        operation: 'edit',
        nativeParams,
        references: [{ data: png, mimeType: 'image/png' }],
        output: { directory: '.', targets: {} },
        signal: controller.signal,
      })
    ).rejects.toThrow()
    expect(calls).toHaveLength(0)
  })

  it('binds all four current models without a profile and keeps 4K on 2.6 only', async () => {
    const { openAIImageProvider } = await import('../capabilities.js')
    const registry = createImageProviderRegistry([openAIImageProvider])
    const models = [
      'gpt-image-2.6-flare',
      'gpt-image-2.6-sunburst',
      'gpt-image-2.5-flare',
      'gpt-image-2.5-sunburst',
    ]
    for (const model of models) {
      const binding = registry.bind({
        IMAGE_MODEL: model,
        IMAGE_API_KEY: 'test-openai-key',
        IMAGE_API_BASE_URL: endpoint,
      })
      expect(binding.config.capabilityProfile).toBe(model)
      expect(binding.config.nativeOptions).toEqual({ quality: 'auto' })
    }
    for (const model of models.slice(0, 2)) {
      const binding = registry.bind({
        IMAGE_MODEL: model,
        IMAGE_API_KEY: 'test-openai-key',
        IMAGE_API_BASE_URL: endpoint,
      })
      expect(binding.capabilities.generate?.imageSizes).toEqual(['1K', '2K', '4K'])
    }
    for (const model of models.slice(2)) {
      const binding = registry.bind({
        IMAGE_MODEL: model,
        IMAGE_API_KEY: 'test-openai-key',
        IMAGE_API_BASE_URL: endpoint,
      })
      expect(binding.capabilities.generate?.imageSizes).toEqual(['1K', '2K'])
    }
  })
})
