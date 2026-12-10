import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { imageFixture } from '../../tests/helpers/imageFixtures.js'
import {
  expectString,
  parseJsonObject,
  parseToolPayload,
  readPath,
} from '../../tests/helpers/inspect.js'
import {
  createTestUrlImageProvider,
  TEST_ALLOWED_DOWNLOAD_VARIABLE,
  testProviderConfig,
} from '../../tests/helpers/urlImageProvider.js'
import { createImageProviderRegistry } from '../imageProviderRegistry.js'
import { createMCPServer } from '../mcpServer.js'

describe('provider adapter contract', () => {
  const png = imageFixture('png')
  let outputDir: string
  let origin: string
  let target: string
  let downloaded: Buffer
  let downloadStatus: number
  const imageCalls: { key: string | undefined; body: Record<string, unknown> }[] = []
  const downloadKeys: (string | undefined)[] = []
  const upstream = createServer(async (request, reply) => {
    if (request.url === '/generate') {
      const chunks: Buffer[] = []
      for await (const chunk of request) {
        chunks.push(Buffer.from(chunk))
      }
      const text = Buffer.concat(chunks).toString('utf8')
      imageCalls.push({
        key: request.headers.authorization,
        body: text ? parseJsonObject(text) : {},
      })
      reply.setHeader('Content-Type', 'application/json')
      reply.end(JSON.stringify({ url: target }))
      return
    }
    downloadKeys.push(request.headers.authorization)
    reply.writeHead(downloadStatus, { 'Content-Type': 'image/png' })
    reply.end(downloaded)
  })

  beforeEach(async () => {
    imageCalls.length = 0
    downloadKeys.length = 0
    downloadStatus = 200
    downloaded = png
    outputDir = await mkdtemp(join(tmpdir(), 'provider-adapter-'))
    await new Promise<void>((done) => upstream.listen(0, '127.0.0.1', done))
    const address = upstream.address()
    if (!address || typeof address === 'string') {
      throw new Error('Missing loopback address')
    }
    origin = `http://127.0.0.1:${address.port}`
    target = `${origin}/image.png`
  })

  afterEach(async () => {
    await new Promise<void>((done) => upstream.close(() => done()))
    await rm(outputDir, { recursive: true, force: true })
  })

  function instance(overrides: NodeJS.ProcessEnv = {}): ReturnType<typeof createMCPServer> {
    const env = { ...testProviderConfig(`${origin}/generate`, outputDir, origin), ...overrides }
    const registry = createImageProviderRegistry([createTestUrlImageProvider(env)])
    return createMCPServer({}, registry.bind(env), registry)
  }

  async function call(): ReturnType<ReturnType<typeof createMCPServer>['callTool']> {
    return instance().callTool('generate_image', { prompt: 'A green cup' })
  }

  it.each([undefined, 'preview'])(
    'uses its native mode %s and keeps download credentials separate',
    async (mode) => {
      const result = await instance({ TEST_IMAGE_MODE: mode }).callTool('generate_image', {
        prompt: 'A green cup',
      })
      expect(result.isError).toBe(false)
      expect(imageCalls).toEqual([
        {
          key: 'Bearer test-url-key',
          body: { model: 'test-url-image-v1', mode: mode ?? 'url', prompt: 'A green cup' },
        },
      ])
      expect(downloadKeys).toEqual([undefined])
      const uri = expectString(
        readPath(parseToolPayload(result), 'resource', 'uri'),
        'resource URI'
      )
      expect(await readFile(fileURLToPath(uri))).toEqual(png)
    }
  )

  it.each([
    { TEST_IMAGE_MODE: 'invalid' },
    { [TEST_ALLOWED_DOWNLOAD_VARIABLE]: '' },
    { [TEST_ALLOWED_DOWNLOAD_VARIABLE]: 'https://example.invalid' },
  ])('rejects invalid native configuration (%j) before HTTP', (overrides) => {
    expect(() => instance(overrides)).toThrow(/TEST_IMAGE_/u)
    expect(imageCalls).toEqual([])
    expect(downloadKeys).toEqual([])
  })

  it.each(['other-port', 'credentials', 'relative'])('refuses a %s download URL', async (kind) => {
    const url = new URL(target)
    if (kind === 'other-port') {
      url.port = url.port === '1' ? '2' : '1'
    }
    if (kind === 'credentials') {
      url.username = 'untrusted'
    }
    target = kind === 'relative' ? '/image.png' : url.href
    const result = await call()
    expect(readPath(parseToolPayload(result), 'error', 'code')).toBe('UPSTREAM_RESPONSE')
    expect(imageCalls).toHaveLength(1)
    expect(downloadKeys).toEqual([])
    expect(await readdir(outputDir)).toEqual([])
  })

  it('rejects unsupported tool options without requests', async () => {
    const result = await instance().callTool('generate_image', {
      prompt: 'test',
      useGoogleSearch: true,
    })
    expect(readPath(parseToolPayload(result), 'error', 'code')).toBe('UNSUPPORTED_OPTION')
    expect(imageCalls).toEqual([])
    expect(downloadKeys).toEqual([])
  })

  it.each(['oversized', 'malformed'])('refuses an %s download and saves no file', async (kind) => {
    downloaded = kind === 'oversized' ? Buffer.alloc(1025) : Buffer.from('not a PNG')
    const result = await call()
    expect(readPath(parseToolPayload(result), 'error', 'code')).toBe('UPSTREAM_RESPONSE')
    expect(downloadKeys).toEqual([undefined])
    expect(await readdir(outputDir)).toEqual([])
  })

  it('maps a rejected download status to a bounded public error', async () => {
    downloadStatus = 401
    const result = await call()
    expect(readPath(parseToolPayload(result), 'error', 'code')).toBe('UPSTREAM_AUTH')
    expect(Buffer.byteLength(JSON.stringify(result), 'utf8')).toBeLessThanOrEqual(2048)
    expect(await readdir(outputDir)).toEqual([])
  })
})
