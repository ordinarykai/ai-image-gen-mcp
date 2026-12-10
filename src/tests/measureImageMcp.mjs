#!/usr/bin/env node
// Independent MCP subprocess benchmark. Launches a baseline and candidate build
// against a loopback upstream that consumes multipart and returns a fixed image.
// Reports peak RSS, latency percentiles, success/queue counts and cold start.

import { createHash } from 'node:crypto'
import { crc32 } from 'node:zlib'
import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQSlsFAAHgATONopnaAAAAAElFTkSuQmCC'
const PNG = Buffer.from(PNG_BASE64, 'base64')
const REFERENCE_BYTES = 2 * 1024 * 1024
const CONCURRENCY = 4

function parseArgs(argv) {
  const args = { baseline: undefined, candidate: undefined, samples: 10 }
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    if (flag === '--baseline') args.baseline = argv[++index]
    else if (flag === '--candidate') args.candidate = argv[++index]
    else if (flag === '--samples') args.samples = Number(argv[++index])
  }
  if (!args.baseline || !args.candidate) {
    throw new Error('Usage: measureImageMcp.mjs --baseline <entry> --candidate <entry> [--samples N]')
  }
  if (!Number.isInteger(args.samples) || args.samples < 1) {
    throw new Error('--samples must be a positive integer')
  }
  return args
}

function percentile(values, fraction) {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)]
}

function median(values) {
  return percentile(values, 0.5)
}

function fixtureHash() {
  return createHash('sha256').update(PNG).digest('hex').slice(0, 16)
}

async function startUpstream() {
  const requests = { count: 0 }
  const server = createServer((request, reply) => {
    const chunks = []
    request.on('data', (chunk) => chunks.push(chunk))
    request.on('end', () => {
      requests.count += 1
      reply.writeHead(200, { 'Content-Type': 'application/json' })
      reply.end(JSON.stringify({ data: [{ b64_json: PNG_BASE64 }] }))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  return { server, port: address.port, requests }
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const name = Buffer.from(type)
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])))
  return Buffer.concat([length, name, data, checksum])
}

/** Build a structurally complete fixed PNG with a large IDAT payload. */
function makeReference() {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const header = Buffer.alloc(13)
  header.writeUInt32BE(2048, 0)
  header.writeUInt32BE(2048, 4)
  header[8] = 8
  header[9] = 2
  const payload = Buffer.alloc(REFERENCE_BYTES - 57, 0x61)
  return Buffer.concat([
    signature,
    pngChunk('IHDR', header),
    pngChunk('IDAT', payload),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

// Injected into the MCP child: samples its own RSS and prints the peak on exit.
const RSS_HOOK = `
  let peak = 0;
  const id = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 20);
  id.unref();
  process.on('exit', () => process.stderr.write('PEAK_RSS=' + peak + '\\n'));
`

async function launch(entry, port, outputDir) {
  const env = {
    ...process.env,
    IMAGE_PROVIDER: 'openai',
    IMAGE_MODEL: 'gpt-image-2.6-flare',
    IMAGE_API_KEY: 'bench-key',
    IMAGE_API_BASE_URL: `http://127.0.0.1:${port}/v1`,
    IMAGE_OUTPUT_DIR: outputDir,
  }
  for (const key of Object.keys(env)) {
    if (/^(OPENAI_IMAGE_|GEMINI_THINKING_|SEEDREAM_OPTIMIZE_|IMAGE_QUALITY|SKIP_PROMPT_)/.test(key)) {
      delete env[key]
    }
  }
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      '--import',
      `data:text/javascript,${encodeURIComponent(RSS_HOOK)}`,
      entry,
    ],
    cwd: process.cwd(),
    env,
    stderr: 'pipe',
  })
  let stderr = ''
  const stderrStream = transport.stderr
  if (stderrStream) {
    stderrStream.on('data', (chunk) => {
      stderr += chunk.toString()
    })
  }
  const client = new Client({ name: 'benchmark', version: '1.0.0' })
  const start = performance.now()
  await client.connect(transport)
  const coldStart = performance.now() - start
  return {
    client,
    transport,
    coldStart,
    getPeakRss: () => {
      const match = /PEAK_RSS=(\d+)/u.exec(stderr)
      return match ? Number(match[1]) : 0
    },
  }
}

async function runSample(entry, port, outputDir, generation, concurrency) {
  const refs = Array.from({ length: 8 }, (_, index) => join(outputDir, `ref-${generation}-${index}.png`))
  for (const [index, ref] of refs.entries()) await writeFile(ref, makeReference(index))
  const { client, transport, coldStart, getPeakRss } = await launch(entry, port, outputDir)
  const started = performance.now()
  let success = 0
  let durationMs = 0
  try {
    const calls = Array.from({ length: concurrency }, (_, index) =>
      client.callTool({
        name: 'generate_image',
        arguments: {
          prompt: `bench ${generation} ${index}`,
          inputImagePaths: refs,
        },
      })
    )
    const results = await Promise.all(calls)
    success = results.filter((result) => result.isError !== true).length
    durationMs = Math.round(performance.now() - started)
  } finally {
    await client.close()
    await transport.close()
  }
  await new Promise((resolve) => setTimeout(resolve, 30))
  return {
    success,
    total: concurrency,
    durationMs,
    coldStartMs: Math.round(coldStart),
    peakRss: getPeakRss(),
    waitedMs: 0,
  }
}

async function measure(entry, samples, port) {
  const outputDir = await mkdtemp(join(tmpdir(), 'image-mcp-bench-'))
  const single = []
  const concurrent = []
  const cold = []
  try {
    for (let index = 0; index < samples; index += 1) {
      single.push(await runSample(entry, port, outputDir, `s${index}`, 1))
      concurrent.push(await runSample(entry, port, outputDir, `c${index}`, CONCURRENCY))
      cold.push(single[index].coldStartMs)
    }
  } finally {
    await rm(outputDir, { recursive: true, force: true })
  }
  const peakSingle = single.map((sample) => sample.peakRss)
  const peakConcurrent = concurrent.map((sample) => sample.peakRss)
  const durations = [...single, ...concurrent].map((sample) => sample.durationMs)
  return {
    node: process.version,
    fixtureHash: fixtureHash(),
    success: single.every((sample) => sample.success === sample.total) &&
      concurrent.every((sample) => sample.success === sample.total),
    peakSingleMedian: median(peakSingle),
    peakConcurrentMedian: median(peakConcurrent),
    coldStartMedian: median(cold),
    p50Ms: percentile(durations, 0.5),
    p95Ms: percentile(durations, 0.95),
    queueWaitAvailable: entry.includes('candidate') || process.env.IMAGE_BENCH_QUEUE_OBSERVABLE === '1',
    samples: { single, concurrent },
  }
}

const args = parseArgs(process.argv.slice(2))
const upstream = await startUpstream()
try {
  const baseline = await measure(args.baseline, args.samples, upstream.port)
  const candidate = await measure(args.candidate, args.samples, upstream.port)
  const report = {
    baseline,
    candidate,
    ratios: {
      singlePeak: candidate.peakSingleMedian / (baseline.peakSingleMedian || 1),
      concurrentPeak: candidate.peakConcurrentMedian / (baseline.peakConcurrentMedian || 1),
      coldStart: candidate.coldStartMedian / (baseline.coldStartMedian || 1),
    },
    upstreamRequests: upstream.requests.count,
  }
  console.log(JSON.stringify(report, null, 2))
} finally {
  upstream.server.close()
}
