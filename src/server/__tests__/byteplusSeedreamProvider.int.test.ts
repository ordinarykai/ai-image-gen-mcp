import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { imageFixture } from '../../tests/helpers/imageFixtures.js'
import {
  expectArray,
  expectRecord,
  firstContentText,
  readPath,
} from '../../tests/helpers/inspect.js'
import { createMCPServer } from '../mcpServer.js'

const PNG = imageFixture('png')
const PROMPT = 'Keep "春日限定" exactly'

interface Call {
  path: string | undefined
  authorization: string | undefined
  apiKey: string | undefined
  body: string
  isMultipart: boolean
}

const PLATFORMS = [
  {
    provider: 'openai',
    model: 'gpt-image-2.6-flare',
    basePath: '/v1',
    expectedPath: '/v1/images/generations',
    authHeader: 'authorization',
    authValue: 'Bearer test-key',
  },
  {
    provider: 'gemini',
    model: 'gemini-nano-banana-3',
    basePath: '',
    expectedPath: '/v1beta/models/gemini-nano-banana-3:generateContent',
    authHeader: 'x-goog-api-key',
    authValue: 'test-key',
  },
  {
    provider: 'seedream',
    model: 'dola-seedream-5-0-pro-260628',
    basePath: '/api/v3',
    expectedPath: '/api/v3/images/generations',
    authHeader: 'authorization',
    authValue: 'Bearer test-key',
  },
] as const

describe('three-platform MCP matrix', () => {
  const calls: Call[] = []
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
        authorization: request.headers.authorization,
        apiKey: typeof apiKey === 'string' ? apiKey : undefined,
        body: Buffer.concat(chunks).toString('utf8'),
        isMultipart: (request.headers['content-type'] ?? '').includes('multipart/'),
      })
      reply.writeHead(status, { 'Content-Type': 'application/json' })
      reply.end(JSON.stringify(response))
    })
  })
  let endpoint: string
  let outputDir: string

  function resultBody(provider: string): unknown {
    if (provider === 'gemini') {
      return {
        candidates: [
          {
            content: {
              parts: [{ inlineData: { data: PNG.toString('base64'), mimeType: 'image/png' } }],
            },
            finishReason: 'STOP',
          },
        ],
      }
    }
    return { data: [{ b64_json: PNG.toString('base64') }] }
  }

  beforeEach(async () => {
    calls.length = 0
    status = 200
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
    const address = upstream.address()
    if (!address || typeof address === 'string') {
      throw new Error('No local HTTP address')
    }
    endpoint = `http://127.0.0.1:${address.port}`
    outputDir = await mkdtemp(join(tmpdir(), 'platform-matrix-'))
  })

  afterEach(async () => {
    await new Promise<void>((resolve) => upstream.close(() => resolve()))
    await rm(outputDir, { recursive: true, force: true })
  })

  function configureEnv(provider: string, model: string, basePath: string): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env }
    for (const key of Object.keys(env)) {
      if (/^(IMAGE_|OPENAI_IMAGE_|GEMINI_THINKING_|SEEDREAM_OPTIMIZE_|SKIP_PROMPT_)/.test(key)) {
        delete env[key]
      }
    }
    Object.assign(env, {
      IMAGE_PROVIDER: provider,
      IMAGE_MODEL: model,
      IMAGE_API_KEY: 'test-key',
      IMAGE_API_BASE_URL: `${endpoint}${basePath}`,
      IMAGE_OUTPUT_DIR: outputDir,
    })
    return env
  }

  async function invoke(provider: string, model: string, basePath: string): Promise<unknown> {
    response = resultBody(provider)
    const previous = process.env
    try {
      process.env = configureEnv(provider, model, basePath)
      return await createMCPServer().callTool('generate_image', { prompt: PROMPT })
    } finally {
      process.env = previous
    }
  }

  it.each(PLATFORMS)(
    'routes $provider to one image call with the bound model and no text call',
    async (platform) => {
      const result = expectRecord(
        await invoke(platform.provider, platform.model, platform.basePath),
        'tool result'
      )
      expect(result['isError']).toBe(false)
      expect(calls).toHaveLength(1)
      expect(calls[0]?.path).toBe(platform.expectedPath)
      const header =
        platform.authHeader === 'authorization' ? calls[0]?.authorization : calls[0]?.apiKey
      expect(header).toBe(platform.authValue)
      expect(calls[0]?.isMultipart).toBe(false)
      const payload = expectRecord(JSON.parse(firstContentText(result)), 'payload')
      const uri = readPath(payload, 'resource', 'uri')
      expect(typeof uri).toBe('string')
      expect(await readFile(fileURLToPath(String(uri)))).toEqual(PNG)
      const metadata = expectRecord(readPath(payload, 'metadata'), 'metadata')
      expect(metadata['provider']).toBe(platform.provider)
      expect(metadata['model']).toBe(platform.model)
    }
  )

  it('preserves the caller prompt verbatim on the wire for each platform', async () => {
    for (const platform of PLATFORMS) {
      calls.length = 0
      await invoke(platform.provider, platform.model, platform.basePath)
      expect(calls).toHaveLength(1)
      const body = calls[0]?.body ?? ''
      if (platform.provider === 'gemini') {
        const parsed = JSON.parse(body)
        const contents = expectArray(parsed['contents'], 'contents')
        const first = expectRecord(contents[0], 'first content')
        const parts = expectArray(first['parts'], 'parts')
        expect(parts).toContainEqual({ text: PROMPT })
      } else if (platform.provider === 'openai') {
        expect(JSON.parse(body)['prompt']).toBe(PROMPT)
      } else {
        expect(String(JSON.parse(body)['prompt'])).toContain(PROMPT)
      }
    }
  })

  it('reports a bounded upstream auth error without exposing the response body', async () => {
    status = 401
    response = { error: { message: 'PRIVATE-UPSTREAM-BODY-MARKER' } }
    const result = expectRecord(await invoke('openai', 'gpt-image-2.6-flare', '/v1'), 'tool result')
    expect(result['isError']).toBe(true)
    expect(Buffer.byteLength(JSON.stringify(result), 'utf8')).toBeLessThanOrEqual(2048)
    expect(JSON.stringify(result)).not.toContain('PRIVATE-UPSTREAM-BODY-MARKER')
  })

  it('saves an edited reference in order for the bound platform', async () => {
    const first = join(outputDir, 'first.png')
    const second = join(outputDir, 'second.png')
    await writeFile(first, PNG)
    await writeFile(second, imageFixture('png-alpha'))
    response = { data: [{ b64_json: PNG.toString('base64') }] }
    const previous = process.env
    try {
      process.env = configureEnv('openai', 'gpt-image-2.6-flare', '/v1')
      const result = expectRecord(
        await createMCPServer().callTool('generate_image', {
          prompt: 'Combine in order',
          inputImagePaths: [first, second],
        }),
        'tool result'
      )
      expect(result['isError']).toBe(false)
      expect(calls).toHaveLength(1)
      expect(calls[0]?.path).toBe('/v1/images/edits')
      expect(calls[0]?.isMultipart).toBe(true)
    } finally {
      process.env = previous
    }
  })
})
