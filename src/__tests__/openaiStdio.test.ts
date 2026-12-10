import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { describe, expect, it } from 'vitest'
import { imageFixture } from '../tests/helpers/imageFixtures.js'
import {
  expectDefined,
  expectString,
  parseJsonObject,
  parseToolPayload,
  readPath,
} from '../tests/helpers/inspect.js'

interface Capture {
  path: string | undefined
  authorization: string | undefined
  body: Buffer
  contentType: string
}

async function checkStdioEdits(
  client: Client,
  requests: readonly Capture[],
  outputDir: string,
  image: Buffer
): Promise<void> {
  const prompt =
    'Image 1 is the poster. Change only its title to "春日限定". If supplied, use image 2 only for the lettering style.'
  const references = [image, imageFixture('png-alpha')]
  const paths = await Promise.all(
    references.map(async (bytes, index) => {
      const path = join(outputDir, `reference-${index + 1}.png`)
      await writeFile(path, bytes)
      return path
    })
  )
  const inline = references.map((bytes) => ({
    mimeType: 'image/png',
    data: bytes.toString('base64'),
  }))
  const inputs = [
    { inputImagePaths: paths.slice(0, 1) },
    { inputImagePaths: paths },
    { inputImages: inline },
  ]
  for (const [requestIndex, input] of inputs.entries()) {
    const count = input.inputImagePaths?.length ?? inline.length
    const edited = await client.callTool({
      name: 'generate_image',
      arguments: { prompt, ...input },
    })
    expect(edited.isError).toBe(false)
    expect(requests).toHaveLength(requestIndex + 2)
    const sent = expectDefined(requests[requestIndex + 1], 'edit HTTP request')
    expect(sent.path).toBe('/custom/v1/images/edits')
    expect(sent.authorization).toBe('Bearer test-key')
    const multipart = await new Response(new Uint8Array(sent.body), {
      headers: { 'content-type': sent.contentType },
    }).formData()
    expect(multipart.get('model')).toBe('relay-image-v2')
    expect(multipart.get('quality')).toBe('auto')
    expect(multipart.get('prompt')).toBe(prompt)
    const uploads = multipart.getAll('image[]')
    expect(uploads).toHaveLength(count)
    for (const [index, upload] of uploads.entries()) {
      if (!(upload instanceof File)) {
        throw new Error('Expected multipart file')
      }
      expect(Buffer.from(await upload.arrayBuffer())).toEqual(references[index])
    }
    const editedUri = expectString(
      readPath(parseToolPayload(edited), 'resource', 'uri'),
      'resource.uri'
    )
    expect(await readFile(fileURLToPath(editedUri))).toEqual(image)
  }
  const legacy = await client.callTool({
    name: 'generate_image',
    arguments: { prompt, blendImages: true, inputImagePaths: paths },
  })
  expect(readPath(parseToolPayload(legacy), 'error', 'code')).toBe('INVALID_INPUT')
  expect(requests).toHaveLength(4)
}

describe('OpenAI stdio generation', () => {
  it.each([undefined, 'auto', 'low', 'medium', 'high', 'xhigh', 'max'])(
    'uses the bound model and native quality %s',
    async (quality) => {
      const requests: Capture[] = []
      const image = imageFixture('png')
      const upstream = createServer(async (request, response) => {
        const chunks: Buffer[] = []
        for await (const chunk of request) {
          chunks.push(Buffer.from(chunk))
        }
        requests.push({
          path: request.url,
          authorization: request.headers.authorization,
          body: Buffer.concat(chunks),
          contentType: request.headers['content-type'] ?? '',
        })
        response.setHeader('content-type', 'application/json')
        response.end(JSON.stringify({ data: [{ b64_json: image.toString('base64') }] }))
      })
      await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
      const address = upstream.address()
      if (!address || typeof address === 'string') {
        throw new Error('No local HTTP address')
      }
      const outputDir = await mkdtemp(join(tmpdir(), 'openai-stdio-'))
      const env: Record<string, string> = {}
      for (const [key, value] of Object.entries(process.env)) {
        if (
          value !== undefined &&
          !/^(IMAGE_|OPENAI_IMAGE_|GEMINI_THINKING_|SEEDREAM_OPTIMIZE_|SKIP_PROMPT_)/.test(key)
        ) {
          env[key] = value
        }
      }
      Object.assign(env, {
        IMAGE_PROVIDER: 'openai',
        IMAGE_MODEL: 'relay-image-v2',
        IMAGE_MODEL_PROFILE: 'gpt-image-2.6-flare',
        IMAGE_API_KEY: 'test-key',
        IMAGE_API_BASE_URL: `http://127.0.0.1:${address.port}/custom/v1`,
        IMAGE_OUTPUT_DIR: outputDir,
        ...(quality !== undefined && { OPENAI_IMAGE_QUALITY: quality }),
      })
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: ['dist/index.js'],
        cwd: fileURLToPath(new URL('../..', import.meta.url)),
        env,
        stderr: 'pipe',
      })
      const client = new Client({ name: 'stdio-contract-test', version: '1.0.0' })
      try {
        await client.connect(transport)
        const result = await client.callTool({
          name: 'generate_image',
          arguments: { prompt: '  Original prompt  ' },
        })
        expect(result.isError).toBe(false)
        expect(requests).toHaveLength(1)
        expect(requests[0]?.path).toBe('/custom/v1/images/generations')
        expect(requests[0]?.authorization).toBe('Bearer test-key')
        expect(parseJsonObject(requests[0]?.body.toString('utf8') ?? '')).toMatchObject({
          model: 'relay-image-v2',
          prompt: '  Original prompt  ',
          quality: quality ?? 'auto',
          size: '1024x1024',
        })
        const payload = parseToolPayload(result)
        const uri = expectString(readPath(payload, 'resource', 'uri'), 'resource.uri')
        expect(await readFile(fileURLToPath(uri))).toEqual(image)
        if (quality === undefined) {
          await checkStdioEdits(client, requests, outputDir, image)
        }
      } finally {
        await client.close()
        await new Promise<void>((resolve, reject) =>
          upstream.close((error) => (error ? reject(error) : resolve()))
        )
        await rm(outputDir, { recursive: true, force: true })
      }
    }
  )
})
