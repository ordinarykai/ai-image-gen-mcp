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
const jpeg = imageFixture('jpeg')

interface Capture {
  path: string | undefined
  authorization: string | undefined
  body: Record<string, unknown>
}

describe('Seedream REST image contract', () => {
  const calls: Capture[] = []
  let response: unknown
  let status: number
  const upstream = createServer((request, reply) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => {
      chunks.push(chunk)
    })
    request.on('end', () => {
      calls.push({
        path: request.url,
        authorization: request.headers.authorization,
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
    response = { data: [{ b64_json: jpeg.toString('base64') }] }
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
    const address = upstream.address()
    if (!address || typeof address === 'string') {
      throw new Error('No local HTTP address')
    }
    endpoint = `http://127.0.0.1:${address.port}/api/v3`
  })

  afterEach(async () => {
    await new Promise<void>((resolve) => upstream.close(() => resolve()))
  })

  interface RunOptions {
    mode?: string
    size?: string
    ratio?: string
    format?: 'png' | 'jpeg'
    transparent?: boolean
    model?: string
  }

  async function run(
    operation: 'generate' | 'edit',
    options: RunOptions = {},
    refs: { data: Buffer; mimeType: 'image/png' | 'image/jpeg'; hasAlpha: boolean }[] = []
  ): Promise<NormalizedImage> {
    const { seedreamImageProvider } = await import('../capabilities.js')
    const binding = createImageProviderRegistry([seedreamImageProvider]).bind({
      IMAGE_PROVIDER: 'seedream',
      IMAGE_MODEL: options.model ?? 'dola-seedream-5-0-pro-260628',
      IMAGE_API_KEY: 'test-ark-key',
      IMAGE_API_BASE_URL: endpoint,
      ...(options.mode && { SEEDREAM_OPTIMIZE_PROMPT_MODE: options.mode }),
    })
    const request = {
      prompt: '  Keep "春日限定"  ',
      ...(operation === 'edit' && { inputImagePaths: refs.map((_, index) => `/tmp/${index}.png`) }),
      ...(options.size && { imageSize: options.size }),
      ...(options.ratio && { aspectRatio: options.ratio }),
      ...(options.format && { outputFormat: options.format }),
      ...(options.transparent && { transparentBackground: true }),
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

  it('sends native optimize mode and omits output format by default', async () => {
    expect(await run('generate', { mode: 'fast', size: '2K', ratio: '16:9' })).toEqual({
      data: jpeg,
      mimeType: 'image/jpeg',
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.path).toBe('/api/v3/images/generations')
    expect(calls[0]?.authorization).toBe('Bearer test-ark-key')
    const body = expectRecord(calls[0]?.body, 'request body')
    expect(body['model']).toBe('dola-seedream-5-0-pro-260628')
    expect(body['size']).toBe('2K')
    expect(body['response_format']).toBe('b64_json')
    expect(readPath(body, 'optimize_prompt_options', 'mode')).toBe('fast')
    expect(body['output_format']).toBeUndefined()
    expect(String(body['prompt'])).toContain('Output aspect ratio: 16:9.')
    expect(String(body['prompt'])).toContain('  Keep "春日限定"  ')
  })

  it('sends the bound capability default when the deployment omits optimize mode', async () => {
    await run('generate')
    expect(readPath(calls[0]?.body, 'optimize_prompt_options', 'mode')).toBe('standard')
  })

  it('sends one reference as a data URL string and honors explicit PNG', async () => {
    response = { data: [{ b64_json: png.toString('base64') }] }
    await run('edit', { format: 'png' }, [{ data: png, mimeType: 'image/png', hasAlpha: false }])
    const body = expectRecord(calls[0]?.body, 'request body')
    expect(body['image']).toBe(`data:image/png;base64,${png.toString('base64')}`)
    expect(body['output_format']).toBe('png')
  })

  it('sends ordered references as an array for multi-image editing', async () => {
    response = { data: [{ b64_json: png.toString('base64') }] }
    await run('edit', { format: 'png' }, [
      { data: png, mimeType: 'image/png', hasAlpha: false },
      { data: pngAlpha, mimeType: 'image/png', hasAlpha: true },
    ])
    const body = expectRecord(calls[0]?.body, 'request body')
    const images = expectArray(body['image'], 'image references')
    expect(images).toEqual([
      `data:image/png;base64,${png.toString('base64')}`,
      `data:image/png;base64,${pngAlpha.toString('base64')}`,
    ])
  })

  it('requests transparent output for exactly one alpha PNG reference', async () => {
    response = { data: [{ b64_json: pngAlpha.toString('base64') }] }
    await run('edit', { format: 'png', transparent: true }, [
      { data: pngAlpha, mimeType: 'image/png', hasAlpha: true },
    ])
    expect(readPath(expectRecord(calls[0]?.body, 'body'), 'background')).toBe('transparent')
  })

  it('requires the aspect ratio to match exact pixel dimensions', async () => {
    await expect(run('generate', { size: '1600x900', ratio: '1:1' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    expect(calls).toHaveLength(0)
    await run('generate', { size: '1600x900', ratio: '16:9' })
    expect(readPath(calls[0]?.body, 'prompt')).toBe('  Keep "春日限定"  ')
  })

  it.each([{ format: 'jpeg' as const }, { model: 'doubao-seedream-4-5-251128' }])(
    'rejects PNG when the output contract requires JPEG (%j)',
    async (options) => {
      response = { data: [{ b64_json: png.toString('base64') }] }
      await expect(run('generate', options)).rejects.toMatchObject({ code: 'UPSTREAM_RESPONSE' })
      expect(calls).toHaveLength(1)
    }
  )

  it('rejects opaque upstream PNG for a transparent edit', async () => {
    response = { data: [{ b64_json: png.toString('base64') }] }
    await expect(
      run('edit', { transparent: true }, [
        { data: pngAlpha, mimeType: 'image/png', hasAlpha: true },
      ])
    ).rejects.toMatchObject({ code: 'UPSTREAM_RESPONSE' })
    expect(calls).toHaveLength(1)
  })

  it('rejects transparent generation before an upstream request', async () => {
    await expect(run('generate', { transparent: true })).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPTION',
    })
    expect(calls).toHaveLength(0)
  })

  it.each([
    [{ data: png, mimeType: 'image/png' as const, hasAlpha: false }],
    [{ data: jpeg, mimeType: 'image/jpeg' as const, hasAlpha: false }],
    Array.from({ length: 2 }, () => ({
      data: pngAlpha,
      mimeType: 'image/png' as const,
      hasAlpha: true,
    })),
  ])(
    'rejects incompatible transparent edit input %# with zero HTTP calls',
    async (...references) => {
      await expect(run('edit', { transparent: true }, references)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      })
      expect(calls).toHaveLength(0)
    }
  )

  it('classifies HTTP status without following redirects', async () => {
    status = 401
    await expect(run('generate')).rejects.toMatchObject({ code: 'UPSTREAM_AUTH' })
    expect(calls).toHaveLength(1)
  })

  it('binds all five current models without a profile and keeps per-model capability domains', async () => {
    const { seedreamImageProvider } = await import('../capabilities.js')
    const registry = createImageProviderRegistry([seedreamImageProvider])
    const base = {
      IMAGE_PROVIDER: 'seedream',
      IMAGE_API_KEY: 'test-ark-key',
      IMAGE_API_BASE_URL: endpoint,
    }
    const expectations = [
      {
        model: 'dola-seedream-5-0-pro-260628',
        sizes: ['1K', '1.5K', '2K'],
        formats: ['png', 'jpeg'],
        modes: ['standard', 'fast'],
      },
      {
        model: 'doubao-seedream-5-0-flash-260915',
        sizes: ['1K', '1.5K', '2K'],
        formats: ['png', 'jpeg'],
        modes: ['standard'],
      },
      {
        model: 'doubao-seedream-5-0-260128',
        sizes: ['2K', '3K', '4K'],
        formats: ['png', 'jpeg'],
        modes: ['standard'],
      },
      {
        model: 'doubao-seedream-4-5-251128',
        sizes: ['2K', '4K'],
        formats: ['jpeg'],
        modes: ['standard'],
      },
      {
        model: 'doubao-seedream-4-0-250828',
        sizes: ['1K', '2K', '4K'],
        formats: ['jpeg'],
        modes: ['standard', 'fast'],
      },
    ] as const
    for (const expected of expectations) {
      const binding = registry.bind({ ...base, IMAGE_MODEL: expected.model })
      expect(binding.config.capabilityProfile).toBe(expected.model)
      expect(binding.capabilities.generate?.imageSizes).toEqual([...expected.sizes])
      expect(binding.capabilities.generate?.outputFormats).toEqual([...expected.formats])
      expect(binding.capabilities.nativeOptions['optimizePromptMode'].values).toEqual([
        ...expected.modes,
      ])
    }
  })

  it('rejects fast optimization on models that only support standard', async () => {
    const { seedreamImageProvider } = await import('../capabilities.js')
    expect(() =>
      createImageProviderRegistry([seedreamImageProvider]).bind({
        IMAGE_PROVIDER: 'seedream',
        IMAGE_MODEL: 'doubao-seedream-5-0-flash-260915',
        IMAGE_API_KEY: 'test-ark-key',
        SEEDREAM_OPTIMIZE_PROMPT_MODE: 'fast',
      })
    ).toThrow('SEEDREAM_OPTIMIZE_PROMPT_MODE')
  })
})
