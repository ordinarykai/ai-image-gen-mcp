import { createServer } from 'node:http'
import { gzipSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import {
  imageFixture,
  malformedJpegFixture,
  truncatedImageFixture,
} from '../../tests/helpers/imageFixtures.js'
import {
  createImageFetch,
  normalizeBase64Image,
  normalizeImage,
  readImageResponseJson,
} from '../imageTransport.js'

describe('image normalization', () => {
  it.each([
    ['png', 'image/png'],
    ['png-alpha', 'image/png'],
    ['jpeg', 'image/jpeg'],
    ['jpeg-progressive', 'image/jpeg'],
    ['jpeg-restart', 'image/jpeg'],
    ['webp', 'image/webp'],
  ] as const)('validates %s', (format, mimeType) => {
    const bytes = imageFixture(format)
    expect(
      normalizeBase64Image(bytes.toString('base64'), {
        declaredMimeType: mimeType,
        maxImageBytes: bytes.length,
      })
    ).toEqual({ data: bytes, mimeType })
    expect(() => normalizeImage(truncatedImageFixture(format))).toThrow()
    expect(() =>
      normalizeBase64Image(bytes.toString('base64'), {
        maxImageBytes: bytes.length - 1,
      })
    ).toThrow()
  })

  it.each(['quantization', 'huffman', 'entropy'] as const)(
    'rejects a JPEG with invalid %s',
    (problem) => {
      expect(() => normalizeImage(malformedJpegFixture(problem))).toThrow(
        expect.objectContaining({ code: 'UPSTREAM_RESPONSE' })
      )
    }
  )

  it('rejects an out-of-sequence JPEG restart marker', () => {
    const bytes = imageFixture('jpeg-restart')
    const restart = bytes.indexOf(Buffer.from([0xff, 0xd0]))
    bytes[restart + 1] = 0xd2
    expect(() => normalizeImage(bytes)).toThrow(
      expect.objectContaining({ code: 'UPSTREAM_RESPONSE' })
    )
  })

  it.each(['AA', 'AA===', 'AB==', 'AAB=', 'AAAA\n', 'A-A=', 'A=AA'])(
    'rejects noncanonical Base64 %s',
    (base64) => {
      expect(() => normalizeBase64Image(base64)).toThrow(/Base64/)
    }
  )

  it('rejects contradictory MIME and damaged PNG chunks', () => {
    const png = imageFixture('png')
    expect(() => normalizeImage(png, { declaredMimeType: 'image/jpeg' })).toThrow()
    expect(() => normalizeImage(png, { outputFormat: 'jpeg' })).toThrow()
    png[45] ^= 1
    expect(() => normalizeImage(png)).toThrow()
  })
})

describe('bounded image fetch', () => {
  it('checks streamed JSON and cancels when it exceeds the budget', async () => {
    const cancel = vi.fn()
    const imageFetch = createImageFetch({
      maxResponseBodyBytes: 5,
      fetch: async () =>
        new Response(
          new ReadableStream({
            pull(controller): void {
              controller.enqueue(Buffer.from('1234'))
            },
            cancel,
          })
        ),
    })
    const signal = new AbortController().signal
    const response = await imageFetch('http://localhost', { signal })
    await expect(readImageResponseJson(response, signal)).rejects.toMatchObject({
      code: 'UPSTREAM_RESPONSE',
    })
    expect(cancel).toHaveBeenCalledOnce()
    await expect(readImageResponseJson(new Response('{"ok":true}'), signal)).resolves.toEqual({
      ok: true,
    })
  })
  it('reads only a bounded diagnostic prefix and cancels the remaining error body', async () => {
    const cancel = vi.fn()
    const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>): void => {
      controller.enqueue(Buffer.from('Too many requests. '.repeat(200)))
    })
    const upstream = new Response(new ReadableStream({ pull, cancel }, { highWaterMark: 0 }), {
      status: 429,
    })
    const imageFetch = createImageFetch({ fetch: async () => upstream, maxResponseBodyBytes: 512 })
    await expect(
      imageFetch('http://localhost', { signal: new AbortController().signal })
    ).rejects.toMatchObject({
      code: 'UPSTREAM_RATE_LIMIT',
      statusCode: 429,
      diagnostics: { upstreamMessage: expect.stringMatching(/^Too many requests\..*\.\.\.$/u) },
    })
    expect(pull).toHaveBeenCalledOnce()
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('preserves a known network code without exposing the failure cause', async () => {
    const imageFetch = createImageFetch({
      fetch: async () => {
        const cause = Object.assign(new Error('private destination'), { code: 'ECONNREFUSED' })
        throw new TypeError('fetch failed', { cause })
      },
    })
    const failure = imageFetch('http://localhost', { signal: new AbortController().signal })
    await expect(failure).rejects.toMatchObject({
      code: 'UPSTREAM_FAILURE',
      diagnostics: { networkCode: 'ECONNREFUSED' },
    })
    await expect(failure).rejects.not.toHaveProperty('cause')
  })

  it('counts decompressed chunks and forbids following redirects', async () => {
    const gzip = gzipSync(Buffer.alloc(4096))
    let redirected = false
    const server = createServer((req, res) => {
      if (req.url === '/redirect') {
        res.writeHead(302, { location: '/redirected' }).end()
      } else if (req.url === '/redirected') {
        redirected = true
        res.end()
      } else {
        res.writeHead(200, { 'content-encoding': 'gzip', 'content-length': gzip.length })
        res.end(gzip)
      }
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const address = server.address()
      if (!address || typeof address === 'string') {
        throw new Error('Missing test server address')
      }
      const url = `http://127.0.0.1:${address.port}`
      const imageFetch = createImageFetch({ maxResponseBodyBytes: 1024 })
      const response = await imageFetch(url, { signal: new AbortController().signal })
      await expect(response.arrayBuffer()).rejects.toMatchObject({ code: 'UPSTREAM_RESPONSE' })
      await expect(
        imageFetch(`${url}/redirect`, { signal: new AbortController().signal })
      ).rejects.toMatchObject({
        code: 'UPSTREAM_FAILURE',
        statusCode: 302,
      })
      expect(redirected).toBe(false)
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('cancels an unread body with the original signal', async () => {
    const controller = new AbortController()
    const cancel = vi.fn()
    const imageFetch = createImageFetch({
      fetch: async (_input, init) => {
        expect(init?.signal).toBe(controller.signal)
        return new Response(new ReadableStream({ cancel }))
      },
    })
    const response = await imageFetch('http://localhost', { signal: controller.signal })
    controller.abort()
    await expect(response.arrayBuffer()).rejects.toBe(controller.signal.reason)
    expect(cancel).toHaveBeenCalledOnce()
  })

  it.each(['1', '9007199254740993', 'bogus'])(
    'checks incorrect Content-Length %s',
    async (length) => {
      const imageFetch = createImageFetch({
        fetch: async () => new Response('ab', { headers: { 'content-length': length } }),
      })
      async function read(): Promise<ArrayBuffer> {
        const response = await imageFetch('http://localhost', {
          signal: new AbortController().signal,
        })
        return response.arrayBuffer()
      }
      await expect(read()).rejects.toMatchObject({ code: 'UPSTREAM_RESPONSE' })
    }
  )
})
