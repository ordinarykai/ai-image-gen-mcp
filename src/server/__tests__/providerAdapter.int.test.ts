import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { imageFixture } from '../../tests/helpers/imageFixtures.js'
import {
  expectRecord,
  firstContentText,
  parseJsonObject,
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
  const PNG = imageFixture('png')
  let outputDir: string
  let port: number
  let downloadStatus: number
  let sawAuthorization: boolean
  let upstream: ReturnType<typeof createServer>

  beforeEach(async () => {
    outputDir = await mkdtemp(join(tmpdir(), 'provider-adapter-'))
    downloadStatus = 200
    sawAuthorization = false
    upstream = createServer((request, reply) => {
      if (request.url?.startsWith('/generate')) {
        reply.writeHead(200, { 'Content-Type': 'application/json' })
        reply.end(JSON.stringify({ url: `http://127.0.0.1:${port}/image.png` }))
        return
      }
      sawAuthorization ||= typeof request.headers.authorization === 'string'
      if (downloadStatus !== 200) {
        reply.writeHead(downloadStatus, { 'Content-Type': 'application/json' })
        reply.end(JSON.stringify({ error: 'denied' }))
        return
      }
      reply.writeHead(200, { 'Content-Type': 'image/png' })
      reply.end(PNG)
    })
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
    const address = upstream.address()
    if (!address || typeof address === 'string') {
      throw new Error('No local HTTP address')
    }
    port = address.port
  })

  afterEach(async () => {
    await new Promise<void>((resolve) => upstream.close(() => resolve()))
    await rm(outputDir, { recursive: true, force: true })
  })

  function env(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
    return {
      ...testProviderConfig(`http://127.0.0.1:${port}/generate`, outputDir),
      ...overrides,
    }
  }

  async function call(overrides: Record<string, string> = {}): Promise<Record<string, unknown>> {
    const previous = process.env
    try {
      process.env = env(overrides)
      const provider = createTestUrlImageProvider(process.env)
      const registry = createImageProviderRegistry([provider])
      const binding = registry.bind(process.env)
      return expectRecord(
        await createMCPServer({}, binding, registry).callTool('generate_image', {
          prompt: 'A green cup',
        }),
        'tool result'
      )
    } finally {
      process.env = previous
    }
  }

  it('downloads from an allowed host and publishes without forwarding credentials', async () => {
    const result = await call()
    expect(result['isError']).toBe(false)
    expect(sawAuthorization).toBe(false)
    const payload = parseJsonObject(firstContentText(result))
    const uri = readPath(payload, 'resource', 'uri')
    expect(await readFile(fileURLToPath(String(uri)))).toEqual(PNG)
  })

  it('refuses a download target outside the allowlist', async () => {
    const result = await call({ [TEST_ALLOWED_DOWNLOAD_VARIABLE]: 'example.invalid' })
    expect(result['isError']).toBe(true)
    expect(Buffer.byteLength(JSON.stringify(result), 'utf8')).toBeLessThanOrEqual(2048)
  })

  it('maps a rejected download status to a bounded public error', async () => {
    downloadStatus = 401
    const result = await call()
    expect(result['isError']).toBe(true)
    expect(JSON.stringify(result)).toContain('UPSTREAM')
  })
})
