#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { arch, cpus, platform, release, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { crc32, deflateSync, inflateSync } from 'node:zlib'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQSlsFAAHgATONopnaAAAAAElFTkSuQmCC'
const REFERENCE_BYTES = 2 * 1024 * 1024
const MODEL = 'gpt-image-2.6-flare'
const QUALITY = 'low'

function parseArgs(argv) {
  const options = { samples: 10 }
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index].slice(2)
    if (!['baseline', 'candidate', 'samples'].includes(key) || !argv[index + 1]) {
      throw new Error(`Invalid benchmark argument: ${argv[index]}`)
    }
    options[key] = key === 'samples' ? Number(argv[index + 1]) : resolve(argv[index + 1])
  }
  if (!options.baseline || !options.candidate || !Number.isSafeInteger(options.samples) || options.samples < 1) {
    throw new Error('Usage: measureImageMcp.mjs --baseline <entry> --candidate <entry> [--samples N]')
  }
  return options
}

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function pngChunk(type, data) {
  const chunk = Buffer.alloc(12 + data.length)
  chunk.writeUInt32BE(data.length)
  chunk.write(type, 4, 4, 'ascii')
  data.copy(chunk, 8)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4)
  return chunk
}

function makeReference(index) {
  const width = 512
  const height = 512
  const stride = 1 + width * 3
  const pixels = Buffer.alloc(stride * height)
  for (let row = 0; row < height; row += 1) {
    for (let col = 0; col < width; col += 1) {
      const offset = row * stride + 1 + col * 3
      pixels[offset] = (col + index * 23) & 255
      pixels[offset + 1] = row & 255
      pixels[offset + 2] = (row ^ col ^ (index * 17)) & 255
    }
  }
  const compressed = deflateSync(pixels)
  if (!inflateSync(compressed).equals(pixels)) {
    throw new Error('The reference PNG scanlines cannot be decoded.')
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    pngChunk('IHDR', header),
    pngChunk('IDAT', compressed),
    pngChunk('paDd', Buffer.alloc(REFERENCE_BYTES - 69 - compressed.length)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

async function startUpstream() {
  const requests = []
  const server = createServer((request, reply) => {
    let bytes = 0
    let fields = ''
    request.on('data', (chunk) => {
      bytes += chunk.length
      if (fields.length < 8192) {
        fields += chunk.subarray(0, 8192 - fields.length).toString('latin1')
      }
    })
    request.on('end', () => {
      const model = /name="model"\r\n\r\n([^\r]+)/u.exec(fields)?.[1]
      const quality = /name="quality"\r\n\r\n([^\r]+)/u.exec(fields)?.[1]
      const valid = request.url === '/v1/images/edits' && model === MODEL && quality === QUALITY &&
        bytes > 8 * REFERENCE_BYTES
      requests.push({ bytes, model, quality, valid })
      reply.writeHead(valid ? 200 : 400, { 'Content-Type': 'application/json' })
      reply.end(JSON.stringify({ data: [{ b64_json: PNG_BASE64 }] }))
    })
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  return { server, port: server.address().port, requests }
}

const CHILD_PROBE = `
  import { subscribe } from 'node:diagnostics_channel';
  const report = () => process.stderr.write(
    'BENCH_RSS=' + process.resourceUsage().maxRSS * 1024 + ',' + process.memoryUsage().rss + '\\n'
  );
  subscribe('ai-image-gen-mcp:admission', ({ waitMs }) => {
    process.stderr.write('BENCH_WAIT=' + waitMs + '\\n');
  });
  setInterval(report, 10).unref();
  process.on('exit', report);
`

async function runSample(entry, role, upstream, outputDir, refs, concurrency) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', `data:text/javascript,${encodeURIComponent(CHILD_PROBE)}`, entry],
    cwd: dirname(dirname(entry)),
    env: {
      IMAGE_PROVIDER: 'openai',
      IMAGE_API_KEY: 'bench-key',
      IMAGE_API_BASE_URL: `http://127.0.0.1:${upstream.port}/v1`,
      IMAGE_OUTPUT_DIR: outputDir,
      ...(role === 'baseline'
        ? { IMAGE_QUALITY: 'fast', SKIP_PROMPT_ENHANCEMENT: 'true' }
        : { IMAGE_MODEL: MODEL, OPENAI_IMAGE_QUALITY: QUALITY }),
    },
    stderr: 'pipe',
  })
  let stderr = ''
  transport.stderr?.on('data', (chunk) => { stderr += chunk.toString() })
  const client = new Client({ name: 'image-mcp-benchmark', version: '1.0.0' })
  const firstRequest = upstream.requests.length
  let coldStartMs
  let durationMs
  let calls
  try {
    const started = performance.now()
    await client.connect(transport)
    coldStartMs = performance.now() - started
    const submitted = performance.now()
    calls = await Promise.all(Array.from({ length: concurrency }, async (_, index) => {
      const result = await client.callTool({
        name: 'generate_image',
        arguments: {
          prompt: `Edit the eight references in order. Sample ${index}.`,
          inputImagePaths: refs,
          fileName: `result-${index}.png`,
        },
      }, undefined, { timeout: 300_000 })
      return {
        success: result.isError !== true,
        latencyMs: performance.now() - submitted,
        ...(result.isError && { error: result.content }),
      }
    }))
    durationMs = performance.now() - submitted
    // Capture the child's high-water value after its last response.
    await new Promise((done) => setTimeout(done, 25))
  } finally {
    await client.close()
  }
  const rss = [...stderr.matchAll(/BENCH_RSS=(\d+),(\d+)/gu)]
  if (rss.length === 0) {
    throw new Error(`No RSS observations from ${role}`)
  }
  const waitMs = role === 'candidate'
    ? [...stderr.matchAll(/BENCH_WAIT=([\d.]+)/gu)].map((match) => Number(match[1]))
    : null
  return {
    success: calls.filter((call) => call.success).length,
    total: concurrency,
    coldStartMs,
    durationMs,
    peakRss: Math.max(...rss.map((match) => Number(match[1]))),
    sampledPeakRss: Math.max(...rss.map((match) => Number(match[2]))),
    waitMs,
    calls,
    upstream: upstream.requests.slice(firstRequest),
  }
}

function percentile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.ceil(sorted.length * fraction) - 1]
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle]
}

function summarize(samples) {
  const latencies = samples.flatMap((sample) => sample.calls.map((call) => call.latencyMs))
  return {
    peakRssMedian: median(samples.map((sample) => sample.peakRss)),
    coldStartMedian: median(samples.map((sample) => sample.coldStartMs)),
    p50Ms: percentile(latencies, 0.5),
    p95Ms: percentile(latencies, 0.95),
    success: samples.reduce((count, sample) => count + sample.success, 0),
    total: samples.reduce((count, sample) => count + sample.total, 0),
    samples,
  }
}

async function main(options) {
  const workspace = await mkdtemp(join(tmpdir(), 'image-mcp-bench-'))
  const upstream = await startUpstream()
  try {
    const fixtures = await Promise.all(Array.from({ length: 8 }, async (_, index) => {
      const bytes = makeReference(index)
      if (bytes.length !== REFERENCE_BYTES) {
        throw new Error('Unexpected reference file size.')
      }
      const name = `reference-${index + 1}.png`
      const path = join(workspace, name)
      await writeFile(path, bytes)
      return { name, path, bytes: bytes.length, sha256: digest(bytes) }
    }))
    const results = {}
    const measurements = { baseline: { 1: [], 4: [] }, candidate: { 1: [], 4: [] } }
    for (const role of ['baseline', 'candidate']) {
      const entry = options[role]
      const manifest = JSON.parse(await readFile(join(dirname(dirname(entry)), 'package.json'), 'utf8'))
      results[role] = { version: manifest.version, entrySha256: digest(await readFile(entry)), groups: {} }
    }
    const refs = fixtures.map((item) => item.path)
    for (let index = 0; index < options.samples; index += 1) {
      const roles = index % 2 === 0 ? ['baseline', 'candidate'] : ['candidate', 'baseline']
      for (const concurrency of [1, 4]) {
        for (const role of roles) {
          const outputDir = join(workspace, `${role}-${concurrency}-${index}`)
          measurements[role][concurrency].push(
            await runSample(options[role], role, upstream, outputDir, refs, concurrency)
          )
        }
      }
    }
    for (const role of ['baseline', 'candidate']) {
      for (const concurrency of [1, 4]) {
        results[role].groups[concurrency] = summarize(measurements[role][concurrency])
      }
      results[role].coldStartMedian = median(
        Object.values(measurements[role]).flatMap((samples) => samples.map((sample) => sample.coldStartMs))
      )
    }
    const baseline = results.baseline.groups
    const candidate = results.candidate.groups
    const ratios = {
      singlePeakRss: candidate[1].peakRssMedian / baseline[1].peakRssMedian,
      concurrentPeakRss: candidate[4].peakRssMedian / baseline[4].peakRssMedian,
      coldStart: results.candidate.coldStartMedian / results.baseline.coldStartMedian,
    }
    const thresholds = { singlePeakRss: 1, concurrentPeakRss: 0.8, coldStart: 1.1 }
    const samples = Object.values(results).flatMap((role) => Object.values(role.groups).flatMap((group) => group.samples))
    const allRequestsSucceeded = samples.every((sample) =>
      sample.success === sample.total && sample.upstream.length === sample.total &&
      sample.upstream.every((request) => request.valid)
    )
    const observedEveryAdmission = [1, 4].every((count) =>
      candidate[count].samples.every((sample) => sample.waitMs.length === count)
    )
    const verdict = allRequestsSucceeded && observedEveryAdmission &&
      Object.entries(thresholds).every(([key, threshold]) => ratios[key] <= threshold)
      ? 'PASS' : 'FAIL'
    console.log(JSON.stringify({
      node: process.version,
      machine: { platform: platform(), release: release(), arch: arch(), cpu: cpus()[0]?.model },
      model: MODEL,
      quality: QUALITY,
      fixtures: fixtures.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 })),
      responseSha256: digest(Buffer.from(PNG_BASE64, 'base64')),
      ...results,
      allRequestsSucceeded,
      observedEveryAdmission,
      thresholds,
      ratios,
      verdict,
    }, null, 2))
    if (verdict === 'FAIL') {
      process.exitCode = 1
    }
  } finally {
    await new Promise((done) => upstream.server.close(done))
    await rm(workspace, { recursive: true, force: true })
  }
}

await main(parseArgs(process.argv.slice(2)))
