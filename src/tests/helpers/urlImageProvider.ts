import { classifyImageStatus, UpstreamImageError } from '../../api/errorClassification.js'
import type { ImageProvider, ModelCapabilities, ResolvedImageJob } from '../../api/imageClient.js'
import {
  createImageFetch,
  normalizeImage,
  readImageResponseJson,
} from '../../api/imageTransport.js'
import type { NormalizedImage } from '../../types/image.js'
import { Err, Ok } from '../../types/result.js'
import { ConfigError } from '../../utils/errors.js'

const TEST_URL_PROVIDER_ID = 'test-url'
export const TEST_ALLOWED_DOWNLOAD_VARIABLE = 'TEST_IMAGE_ALLOWED_DOWNLOAD_ORIGIN'
const TEST_IMAGE_MODEL = 'test-url-image-v1'
const DOWNLOAD_LIMIT = 1024

const capabilities: ModelCapabilities = {
  generate: {
    imageSizes: ['1K'],
    aspectRatios: ['1:1'],
    outputFormats: ['png'],
    responseMimeTypes: ['image/png'],
    transparentBackground: false,
    googleSearch: false,
  },
  nativeOptions: {
    mode: { values: ['url', 'preview'], defaultValue: 'url' },
  },
}

function authorizedDownload(raw: unknown, allowedOrigin: string): URL {
  const url = typeof raw === 'string' ? URL.parse(raw) : null
  if (
    url?.protocol !== 'http:' ||
    url.origin !== allowedOrigin ||
    url.username ||
    url.password ||
    url.hash
  ) {
    throw new UpstreamImageError(
      'UPSTREAM_RESPONSE',
      'The download URL is invalid or unauthorized.'
    )
  }
  return url
}

async function execute(job: ResolvedImageJob, allowedOrigin: string): Promise<NormalizedImage> {
  const signal = job.signal
  const fetchImage = createImageFetch({ signal })
  const response = await fetchImage(job.config.baseUrl, {
    method: 'POST',
    headers: { authorization: `Bearer ${job.config.apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: job.config.model,
      prompt: job.prompt,
      mode: job.nativeParams['mode'],
    }),
    signal,
  })
  if (!response.ok) {
    throw classifyImageStatus(response.status)
  }
  const payload = await readImageResponseJson(response, signal)
  const rawUrl =
    typeof payload === 'object' && payload !== null && 'url' in payload ? payload.url : undefined
  const target = authorizedDownload(rawUrl, allowedOrigin)
  const fetchDownload = createImageFetch({ signal, maxResponseBodyBytes: DOWNLOAD_LIMIT })
  const download = await fetchDownload(target, { signal })
  if (!download.ok) {
    throw classifyImageStatus(download.status)
  }
  return normalizeImage(Buffer.from(await download.arrayBuffer()), {
    outputFormat: 'png',
    maxImageBytes: DOWNLOAD_LIMIT,
  })
}

/** A test adapter that binds native settings and accepts only explicitly authorized downloads. */
export function createTestUrlImageProvider(env: NodeJS.ProcessEnv): ImageProvider {
  const allowed = URL.parse(env[TEST_ALLOWED_DOWNLOAD_VARIABLE] ?? '')
  const allowedOrigin = allowed?.origin ?? ''
  return {
    id: TEST_URL_PROVIDER_ID,
    defaultBaseUrl: 'http://127.0.0.1',
    models: new Map([[TEST_IMAGE_MODEL, capabilities]]),
    nativeVariables: { TEST_IMAGE_MODE: 'mode' },
    validateConfig(config): ReturnType<ImageProvider['validateConfig']> {
      if (
        allowed?.protocol !== 'http:' ||
        allowed.href !== `${allowedOrigin}/` ||
        allowedOrigin !== new URL(config.baseUrl).origin
      ) {
        return Err(
          new ConfigError(
            `Invalid ${TEST_ALLOWED_DOWNLOAD_VARIABLE}.`,
            'Set it to the HTTP origin of the configured test image endpoint.'
          )
        )
      }
      return Ok(undefined)
    },
    preflight(config): ReturnType<ImageProvider['preflight']> {
      return Ok({ mode: config.nativeOptions['mode'] })
    },
    async loadTransport(): Promise<(job: ResolvedImageJob) => Promise<NormalizedImage>> {
      return (job) => execute(job, allowedOrigin)
    },
    classifyError(error): Error {
      return error instanceof Error ? error : new Error('Test image request failed')
    },
  }
}

export function testProviderConfig(
  endpoint: string,
  outputDir: string,
  allowedOrigin: string
): NodeJS.ProcessEnv {
  return {
    IMAGE_PROVIDER: TEST_URL_PROVIDER_ID,
    IMAGE_MODEL: TEST_IMAGE_MODEL,
    IMAGE_API_KEY: 'test-url-key',
    IMAGE_API_BASE_URL: endpoint,
    IMAGE_OUTPUT_DIR: outputDir,
    [TEST_ALLOWED_DOWNLOAD_VARIABLE]: allowedOrigin,
  }
}
