import fs, { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { geminiImageProvider } from '../../api/gemini/capabilities.js'
import { buildGeminiBody } from '../../api/gemini/geminiRequest.js'
import { seedreamImageProvider } from '../../api/seedream/capabilities.js'
import {
  assertPublishedImageFits,
  buildPublishedImageResponse,
} from '../../business/responseBuilder.js'
import { grayscalePngFixture, imageFixture } from '../../tests/helpers/imageFixtures.js'
import {
  expectArray,
  expectDefined,
  expectString,
  parseJsonObject,
  parseToolPayload,
  readPath,
} from '../../tests/helpers/inspect.js'
import { IMAGE_REQUEST_TIMEOUT_MS } from '../../types/image.js'
import { createProductionImageProviderRegistry } from '../imageProviderRegistry.js'
import { createMCPServer } from '../mcpServer.js'

const PNG = imageFixture('png')
const REFERENCES = [PNG, imageFixture('png-alpha')]
const PLATFORMS = [
  { id: 'openai', model: 'gpt-image-2.6-flare', path: '/custom/v1', maxReferences: 16 },
  { id: 'gemini', model: 'gemini-nano-banana-3', path: '/custom', maxReferences: 14 },
  {
    id: 'seedream',
    model: 'dola-seedream-5-0-pro-260628',
    path: '/custom/api/v3',
    maxReferences: 10,
  },
] as const

type Platform = (typeof PLATFORMS)[number]
interface Capture {
  path: string | undefined
  authorization: string | undefined
  apiKey: string | string[] | undefined
  contentType: string
  bytes: Buffer
}

function endpointFor(platform: Platform, edits: boolean): string {
  if (platform.id === 'gemini') {
    return `${platform.path}/v1beta/models/${platform.model}:generateContent`
  }
  const route = platform.id === 'openai' && edits ? 'edits' : 'generations'
  return `${platform.path}/images/${route}`
}

async function checkStdioTools(client: Client, platform: Platform): Promise<void> {
  const { tools } = await client.listTools()
  expect(tools.map((tool) => tool.name)).toEqual(['generate_image'])
  const properties = tools[0]?.inputSchema.properties
  expect(properties?.['outputFormat']).toMatchObject({ enum: ['png', 'jpeg'] })
  expect(properties?.['inputImagePaths']).toMatchObject({ maxItems: platform.maxReferences })
  if (platform.id === 'gemini') {
    expect(properties?.['useGoogleSearch']).toMatchObject({ type: 'boolean' })
  } else {
    expect(properties?.['useGoogleSearch']).toBeUndefined()
  }
}

async function checkImageRequest(
  platform: Platform,
  call: Capture,
  prompt: string,
  refs: readonly Buffer[]
): Promise<void> {
  expect(call.path).toBe(endpointFor(platform, refs.length > 0))
  if (platform.id === 'openai' && refs.length > 0) {
    const body = new Response(new Uint8Array(call.bytes), {
      headers: { 'content-type': call.contentType },
    })
    const fields = await body.formData()
    expect(fields.get('model')).toBe(platform.model)
    expect(fields.get('prompt')).toBe(prompt)
    const images = fields.getAll('image[]')
    expect(images).toHaveLength(refs.length)
    for (const [index, bytes] of refs.entries()) {
      const image = images[index]
      if (!(image instanceof File)) {
        throw new Error('Expected a multipart image file')
      }
      expect(image.name).toBe(`input-${index + 1}.png`)
      expect(Buffer.from(await image.arrayBuffer())).toEqual(bytes)
    }
    return
  }
  const body = parseJsonObject(call.bytes.toString('utf8'))
  if (platform.id === 'gemini') {
    const contents = expectArray(body['contents'], 'contents')
    expect(readPath(contents[0], 'parts')).toEqual([
      ...refs.map((bytes) => ({
        inlineData: { data: bytes.toString('base64'), mimeType: 'image/png' },
      })),
      { text: prompt },
    ])
    return
  }
  expect(body['model']).toBe(platform.model)
  expect(body['prompt']).toBe(prompt)
  const inline = refs.map((bytes) => `data:image/png;base64,${bytes.toString('base64')}`)
  expect(body['image']).toEqual(inline.length < 2 ? inline[0] : inline)
}

const HTTP_ERRORS = [
  [400, 'UPSTREAM_FAILURE'],
  [401, 'UPSTREAM_AUTH'],
  [403, 'UPSTREAM_AUTH'],
  [429, 'UPSTREAM_RATE_LIMIT'],
  [502, 'UPSTREAM_FAILURE'],
] as const

const PRIVATE_PROMPT = 'Draw the confidential project mascot'
const PRIVATE_KEY = 'test-key'

describe.each([geminiImageProvider, seedreamImageProvider])(
  '$id HTTP status fallback',
  (provider) => {
    it.each(HTTP_ERRORS)('preserves status %i as %s', (statusCode, code) => {
      expect(provider.classifyError({ status: statusCode })).toMatchObject({ code, statusCode })
    })
  }
)

describe.each(PLATFORMS)('$id MCP loopback matrix', (platform) => {
  const calls: Capture[] = []
  let outputDir: string
  let endpoint: string
  let status: number
  let image: Buffer
  let imageMimeType: 'image/png' | 'image/jpeg'
  let geminiFinishReason: string | undefined
  let errorBody: string | undefined
  const upstream = createServer(async (request, reply) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) {
      chunks.push(Buffer.from(chunk))
    }
    calls.push({
      path: request.url,
      authorization: request.headers.authorization,
      apiKey: request.headers['x-goog-api-key'],
      contentType: request.headers['content-type'] ?? '',
      bytes: Buffer.concat(chunks),
    })
    if (errorBody !== undefined) {
      reply.writeHead(status, { 'Content-Type': 'text/html' }).end(errorBody)
      return
    }
    const data = image.toString('base64')
    let response: unknown = { data: [{ b64_json: data }] }
    if (status !== 200) {
      response = {
        error: {
          code: status === 401 ? 'invalid_api_key' : 'safety_policy_violation',
          status: 'INVALID_ARGUMENT',
          message: `Rejected ${PRIVATE_PROMPT} using ${PRIVATE_KEY} and Bearer another-token at https://provider.test/v1?signature=private-query`,
          body: 'PRIVATE-UPSTREAM-BODY-MARKER',
        },
      }
    } else if (platform.id === 'gemini') {
      response = {
        candidates: [
          {
            ...(geminiFinishReason !== undefined && { finishReason: geminiFinishReason }),
            content: { parts: [{ inlineData: { data, mimeType: imageMimeType } }] },
          },
        ],
      }
    }
    reply.writeHead(status, { 'Content-Type': 'application/json' })
    reply.end(JSON.stringify(response))
  })

  beforeEach(async () => {
    calls.length = 0
    status = 200
    image = PNG
    imageMimeType = 'image/png'
    geminiFinishReason = undefined
    errorBody = undefined
    outputDir = await mkdtemp(join(tmpdir(), 'platform-matrix-'))
    await new Promise<void>((done) => upstream.listen(0, '127.0.0.1', done))
    const address = upstream.address()
    if (!address || typeof address === 'string') {
      throw new Error('Missing loopback address')
    }
    endpoint = `http://127.0.0.1:${address.port}${platform.path}`
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await new Promise<void>((done) => upstream.close(() => done()))
    await rm(outputDir, { recursive: true, force: true })
  })

  function instanceEnv(): Record<string, string> {
    return {
      IMAGE_PROVIDER: platform.id,
      IMAGE_MODEL: platform.model,
      IMAGE_API_KEY: 'test-key',
      IMAGE_API_BASE_URL: endpoint,
      IMAGE_OUTPUT_DIR: outputDir,
    }
  }

  function instance(
    model: string = platform.model,
    directory = outputDir
  ): ReturnType<typeof createMCPServer> {
    const registry = createProductionImageProviderRegistry()
    const binding = registry.bind({
      ...instanceEnv(),
      IMAGE_MODEL: model,
      IMAGE_OUTPUT_DIR: directory,
    })
    return createMCPServer({}, binding, registry)
  }

  it.each([
    [0, '  Create a poster with the exact title "春日限定".  '],
    [
      1,
      '  Image 1 is the main poster. Replace its title with "春日限定". Preserve the layout and other text.  ',
    ],
    [
      2,
      '  Image 1 is the main poster. Replace only its title with "春日限定". Image 2 is a reference for the lettering and colours. Preserve the logo, background and other text.  ',
    ],
  ])(
    'uses real stdio to send one image request with %i ordered references and save the returned bytes',
    async (count, prompt) => {
      const refs = REFERENCES.slice(0, count)
      const paths = await Promise.all(
        refs.map(async (bytes, index) => {
          const path = join(outputDir, `reference-${index + 1}.png`)
          await writeFile(path, bytes)
          return path
        })
      )
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: ['dist/index.js'],
        cwd: fileURLToPath(new URL('../../..', import.meta.url)),
        env: instanceEnv(),
        stderr: 'pipe',
      })
      const client = new Client({ name: 'stdio-platform-matrix', version: '1.0.0' })
      try {
        await client.connect(transport)
        await checkStdioTools(client, platform)
        expect(calls).toHaveLength(0)
        const result = await client.callTool({
          name: 'generate_image',
          arguments: {
            prompt,
            fileName: 'poster',
            ...(paths.length > 0 && { inputImagePaths: paths }),
          },
        })
        expect(result.isError).toBe(false)
        expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(2048)
        expect(calls).toHaveLength(1)
        const call = expectDefined(calls[0], 'image request')
        expect(call.authorization).toBe(platform.id === 'gemini' ? undefined : 'Bearer test-key')
        expect(call.apiKey).toBe(platform.id === 'gemini' ? 'test-key' : undefined)
        await checkImageRequest(platform, call, prompt, refs)
        const payload = parseToolPayload(result)
        expect(readPath(payload, 'metadata', 'provider')).toBe(platform.id)
        expect(readPath(payload, 'metadata', 'model')).toBe(platform.model)
        const uri = expectString(readPath(payload, 'resource', 'uri'), 'resource URI')
        expect(fileURLToPath(uri)).toBe(join(outputDir, 'poster.png'))
        expect(await readFile(fileURLToPath(uri))).toEqual(PNG)
      } finally {
        await client.close()
      }
    }
  )

  it('rejects legacy enhancement options before sending a request', async () => {
    const server = instance()
    for (const field of [
      'purpose',
      'category',
      'blendImages',
      'maintainCharacterConsistency',
      'useWorldKnowledge',
    ]) {
      const result = await server.callTool('generate_image', { prompt: 'test', [field]: true })
      expect(readPath(parseToolPayload(result), 'error', 'code')).toBe('INVALID_INPUT')
    }
    expect(calls).toEqual([])
  })

  it('gives model-specific guidance for the retired quality field with zero requests', async () => {
    const model = platform.id === 'gemini' ? 'gemini-2.5-flash-image' : platform.model
    const result = await instance(model).callTool('generate_image', {
      prompt: 'Draw a poster',
      quality: 'high',
    })
    const guidance =
      platform.id === 'openai'
        ? 'Configure the native option in OPENAI_IMAGE_QUALITY and restart the MCP server.'
        : 'Remove quality from the tool arguments. This model has no native image quality setting.'
    expect(result.isError).toBe(true)
    expect(readPath(parseToolPayload(result), 'error')).toMatchObject({
      code: 'INVALID_INPUT',
      suggestion: guidance,
    })
    expect(Buffer.byteLength(JSON.stringify(result), 'utf8')).toBeLessThanOrEqual(2048)
    expect(calls).toEqual([])
  })

  it('uses the listed JPEG format for the upstream request and the published file', async () => {
    image = imageFixture('jpeg')
    imageMimeType = 'image/jpeg'
    const server = instance()
    const schema = server.getToolsList().tools[0]?.inputSchema
    expect(schema?.properties?.['outputFormat']).toMatchObject({ enum: ['png', 'jpeg'] })
    const result = await server.callTool('generate_image', {
      prompt: 'test',
      fileName: 'poster.JPEG',
      outputFormat: 'jpeg',
    })
    expect(result.isError).toBe(false)
    const call = expectDefined(calls[0], 'JPEG request')
    const body = parseJsonObject(call.bytes.toString('utf8'))
    if (platform.id === 'gemini') {
      expect(readPath(body, 'generationConfig', 'responseFormat', 'image', 'mimeType')).toBe(
        'IMAGE_JPEG'
      )
    } else {
      expect(body['output_format']).toBe('jpeg')
    }
    expect(readPath(parseToolPayload(result), 'resource')).toMatchObject({
      mimeType: 'image/jpeg',
      name: 'poster.jpeg',
    })
    expect(await readFile(join(outputDir, 'poster.jpeg'))).toEqual(image)
  })

  if (platform.id === 'openai') {
    it('publishes default PNG when the unused JPEG reference would exceed the tool budget', async () => {
      const segment = '图'.repeat(62)
      const parent = join(outputDir, segment, segment, segment)
      const png = {
        fileName: 'poster.png',
        fileUri: pathToFileURL(join(parent, 'poster.png')).href,
        mimeType: 'image/png',
        provider: platform.id,
        model: platform.model,
        processingTime: IMAGE_REQUEST_TIMEOUT_MS,
      }
      const base = buildPublishedImageResponse(png)
      const padding = 2048 - Buffer.byteLength(JSON.stringify(base), 'utf8') - 2
      const directory = join(
        parent,
        'a'.repeat(Math.floor(padding / 2)),
        'b'.repeat(Math.ceil(padding / 2))
      )
      const path = join(directory, 'poster.png')
      const fileUri = pathToFileURL(path).href
      expect(() => assertPublishedImageFits({ ...png, fileUri })).not.toThrow()
      expect(() =>
        assertPublishedImageFits({
          ...png,
          fileName: 'poster.jpg',
          fileUri: pathToFileURL(join(directory, 'poster.jpg')).href,
          mimeType: 'image/jpeg',
        })
      ).toThrow('The image file reference is too long.')

      const result = await instance(platform.model, directory).callTool('generate_image', {
        prompt: 'test',
        fileName: 'poster.webp',
      })
      expect(result.isError, JSON.stringify(result)).toBe(false)
      expect(Buffer.byteLength(JSON.stringify(result), 'utf8')).toBeLessThanOrEqual(2048)
      expect(readPath(parseToolPayload(result), 'resource')).toEqual({
        uri: fileUri,
        name: 'poster.png',
        mimeType: 'image/png',
      })
      expect(calls).toHaveLength(1)
      const call = expectDefined(calls[0], 'PNG request')
      expect(parseJsonObject(call.bytes.toString('utf8'))).toMatchObject({ output_format: 'png' })
      expect(await readFile(path)).toEqual(PNG)
    })
  } else {
    it('publishes the returned JPEG when the platform chooses the format', async () => {
      image = imageFixture('jpeg')
      imageMimeType = 'image/jpeg'
      const result = await instance().callTool('generate_image', {
        prompt: 'test',
        fileName: 'poster',
      })
      expect(result.isError).toBe(false)
      expect(await readFile(join(outputDir, 'poster.jpg'))).toEqual(image)
      const body = parseJsonObject(expectDefined(calls[0], 'image request').bytes.toString('utf8'))
      expect(readPath(body['generationConfig'] ?? {}, 'responseFormat')).toBeUndefined()
      expect(body['output_format']).toBeUndefined()
    })
  }

  it('preserves a 4,000-code-point prompt and rejects 4,001 before HTTP', async () => {
    const server = instance()
    const prompt = ` ${'🖼'.repeat(3998)} `
    const schema = server.getToolsList().tools[0]?.inputSchema
    expect(schema?.properties?.['prompt']).toMatchObject({ maxLength: 4000 })
    const success = await server.callTool('generate_image', { prompt })
    expect(success.isError).toBe(false)
    await checkImageRequest(platform, expectDefined(calls[0], 'image request'), prompt, [])
    const failure = await server.callTool('generate_image', { prompt: `${prompt}🖼` })
    expect(readPath(parseToolPayload(failure), 'error', 'code')).toBe('INVALID_INPUT')
    expect(calls).toHaveLength(1)
  })

  if (platform.id === 'gemini') {
    it.each(['SAFETY', 'IMAGE_SAFETY', 'MAX_TOKENS'])(
      'rejects a candidate ending with %s even when it contains a valid image',
      async (finishReason) => {
        geminiFinishReason = finishReason
        const result = await instance().callTool('generate_image', { prompt: 'Draw a poster' })
        expect(result.isError).toBe(true)
        expect(readPath(parseToolPayload(result), 'error', 'code')).toBe('UPSTREAM_RESPONSE')
        expect(calls).toHaveLength(1)
        expect(await readdir(outputDir)).toEqual([])
      }
    )

    it.each(['STOP', undefined])('saves a valid image with finish reason %s', async (reason) => {
      geminiFinishReason = reason
      const result = await instance().callTool('generate_image', {
        prompt: 'Draw a poster',
        fileName: 'poster',
      })
      expect(result.isError).toBe(false)
      expect(calls).toHaveLength(1)
      expect(await readFile(join(outputDir, 'poster.png'))).toEqual(PNG)
    })
  }

  it.runIf(platform.id === 'gemini')(
    'enforces the exact UTF-8 inline body boundary',
    async () => {
      const server = instance()
      const basePrompt = '🖼 春 "字"'
      const placeholder = { data: '', mimeType: 'image/png' }
      const params = { thinkingLevel: 'MEDIUM' }
      const envelope = JSON.stringify(
        buildGeminiBody(basePrompt, params, [placeholder, placeholder])
      )
      const available = 19_999_999 - Buffer.byteLength(envelope)
      const referenceBytes = Math.floor(available / 8) * 3
      const first = join(outputDir, 'first.png')
      const second = join(outputDir, 'second.png')
      const padding = referenceBytes - grayscalePngFixture({ padding: 1 }).length + 1
      const reference = grayscalePngFixture({ padding })
      await Promise.all([writeFile(first, reference), writeFile(second, reference)])
      const prompt = basePrompt + 'a'.repeat(available % 8)
      const args = { prompt, inputImagePaths: [first, second], fileName: 'result' }
      const result = await server.callTool('generate_image', args)
      expect(result.isError, JSON.stringify(result)).toBe(false)
      expect(calls[0]?.bytes.length).toBe(19_999_999)
      for (const extra of ['b', 'bc']) {
        const open = vi.spyOn(fs, 'open')
        const rejection = await server.callTool('generate_image', {
          ...args,
          prompt: prompt + extra,
        })
        expect(readPath(parseToolPayload(rejection), 'error', 'code')).toBe('INPUT_LIMIT')
        expect(open.mock.calls.map(([filePath]) => filePath)).toEqual([
          await fs.realpath(first),
          await fs.realpath(second),
        ])
        open.mockRestore()
      }
      expect(calls).toHaveLength(1)
    },
    15_000
  )

  it('rejects a complete PNG container with broken pixel data before publishing', async () => {
    image = grayscalePngFixture({ compressed: Buffer.from([0x78, 0x9c]) })
    const result = await instance().callTool('generate_image', { prompt: 'test' })
    expect(readPath(parseToolPayload(result), 'error', 'code')).toBe('UPSTREAM_RESPONSE')
    expect(calls).toHaveLength(1)
    expect(await readdir(outputDir)).toEqual([])
  })

  it.skipIf(platform.id === 'openai')('handles grayscale tRNS in a transparent edit', async () => {
    image = grayscalePngFixture({ transparency: [Buffer.from([0, 42])] })
    const input = join(outputDir, 'gray.png')
    await writeFile(input, image)
    const result = await instance().callTool('generate_image', {
      prompt: 'Preserve the transparent background.',
      inputImagePaths: [input],
      transparentBackground: true,
      fileName: 'transparent',
    })
    expect(result.isError).toBe(false)
    expect(calls).toHaveLength(1)
    if (platform.id === 'seedream') {
      const call = expectDefined(calls[0], 'transparent edit request')
      expect(parseJsonObject(call.bytes.toString('utf8'))).toMatchObject({
        background: 'transparent',
        output_format: 'png',
      })
    }
    expect(await readFile(join(outputDir, 'transparent.png'))).toEqual(image)
  })

  it.each(HTTP_ERRORS)(
    'returns safe diagnostics and logs one line for HTTP %i',
    async (statusCode, code) => {
      status = statusCode
      const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      const result = await instance().callTool('generate_image', { prompt: PRIVATE_PROMPT })
      const upstreamCode = statusCode === 401 ? 'invalid_api_key' : 'safety_policy_violation'
      expect(result.isError).toBe(true)
      expect(readPath(parseToolPayload(result), 'error')).toMatchObject({
        code,
        message: expect.stringContaining(`HTTP ${statusCode}, ${upstreamCode}`),
        details: {
          statusCode,
          httpStatus: statusCode,
          upstreamCode,
          upstreamType: 'INVALID_ARGUMENT',
          upstreamMessage: expect.stringContaining('Rejected [REDACTED] using [REDACTED]'),
        },
      })
      expect(Buffer.byteLength(JSON.stringify(result), 'utf8')).toBeLessThanOrEqual(2048)
      expect(stderr).toHaveBeenCalledOnce()
      const log = expectString(stderr.mock.calls[0]?.[0], 'stderr diagnostic')
      expect(log.split(/\r?\n/u)).toHaveLength(1)
      expect(parseJsonObject(log)).toMatchObject({
        metadata: {
          provider: platform.id,
          model: platform.model,
          httpStatus: statusCode,
          upstreamCode,
          upstreamMessage: expect.stringContaining('Rejected [REDACTED] using [REDACTED]'),
        },
      })
      for (const secret of [
        PRIVATE_PROMPT,
        PRIVATE_KEY,
        'another-token',
        'private-query',
        'PRIVATE-UPSTREAM-BODY-MARKER',
      ]) {
        expect(`${JSON.stringify(result)}\n${log}`).not.toContain(secret)
      }
      expect(calls).toHaveLength(1)
      expect(await readdir(outputDir)).toEqual([])
    }
  )

  it('bounds an oversized HTML error page and strips markup and hidden content', async () => {
    status = 502
    errorBody = `<html><script>hidden-script</script><h1>Bad Gateway</h1><p>${'服务暂不可用 '.repeat(12_000)}</p></html>`
    const result = await instance().callTool('generate_image', { prompt: PRIVATE_PROMPT })
    const details = readPath(parseToolPayload(result), 'error', 'details')
    const summary = expectString(readPath(details, 'upstreamMessage'), 'upstream summary')
    expect(summary).toMatch(/^Bad Gateway .*\.\.\.$/u)
    expect(Array.from(summary)).toHaveLength(200)
    expect(details).toMatchObject({ httpStatus: 502 })
    expect(JSON.stringify(result)).not.toMatch(/<(?:html|h1|p)>|hidden-script/u)
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(2048)
  })

  it('shortens a multibyte summary to fit the complete result and keeps the code', async () => {
    status = 404
    errorBody = JSON.stringify({
      error: {
        code: 'model_not_found',
        type: 'invalid_request_error',
        message: '🌋"\\'.repeat(400),
      },
    })
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const result = await instance().callTool('generate_image', { prompt: PRIVATE_PROMPT })
    const error = readPath(parseToolPayload(result), 'error')
    const summary = expectString(readPath(error, 'details', 'upstreamMessage'), 'upstream summary')
    expect(error).toMatchObject({
      code: 'UPSTREAM_FAILURE',
      message: `Upstream request failed (HTTP 404, model_not_found): ${summary}`,
      details: {
        httpStatus: 404,
        upstreamCode: 'model_not_found',
        upstreamType: 'invalid_request_error',
      },
    })
    expect(summary.endsWith('...')).toBe(true)
    expect(Array.from(summary).length).toBeLessThan(250)
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(2048)
    const log = parseJsonObject(expectString(stderr.mock.calls[0]?.[0], 'stderr diagnostic'))
    const logged = expectString(readPath(log, 'metadata', 'upstreamMessage'), 'logged summary')
    expect(logged.length).toBeGreaterThan(summary.length)
  })

  it('removes encoded credentials, quoted bearer tokens and echoed request bodies', async () => {
    status = 400
    errorBody = `<h1>Rejected test&#45;key</h1><p>Bearer &quot;private quoted token&quot;</p><div>Request body: {"prompt":"${PRIVATE_PROMPT}","private":"request-marker"}</div>`
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const result = await instance().callTool('generate_image', { prompt: PRIVATE_PROMPT })
    expect(readPath(parseToolPayload(result), 'error', 'details', 'upstreamMessage')).toBe(
      'Rejected [REDACTED] [REDACTED] [REDACTED]'
    )
    expect(`${JSON.stringify(result)}${stderr.mock.calls[0]?.[0]}`).not.toMatch(
      /request-marker|private quoted token|test-key|test&#45;key/u
    )
  })
})
