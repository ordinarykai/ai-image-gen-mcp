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
    const nativeParams = unwrapOrThrow(
      binding.preflight({ request, operation, referenceByteLengths: [] })
    )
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
