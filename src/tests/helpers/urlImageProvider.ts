import { classifyImageStatus, UpstreamImageError } from '../../api/errorClassification.js'
import type { ImageProvider, ModelCapabilities, ResolvedImageJob } from '../../api/imageClient.js'
import { createImageFetch, normalizeImage } from '../../api/imageTransport.js'
import type { NormalizedImage } from '../../types/image.js'
import { PublicImageError } from '../../utils/errors.js'

/** Configure the test-only URL provider through the same instance wiring as production. */
const TEST_URL_PROVIDER_ID = 'test-url'
export const TEST_ALLOWED_DOWNLOAD_VARIABLE = 'TEST_IMAGE_ALLOWED_DOWNLOAD_HOSTS'
const TEST_IMAGE_MODEL = 'test-url-image-v1'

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
    mode: { values: ['url'], defaultValue: 'url' },
  },
}

function allowedHosts(env: NodeJS.ProcessEnv): string[] {
  return (env[TEST_ALLOWED_DOWNLOAD_VARIABLE] ?? '')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter((host) => host.length > 0)
}

function downloadUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch (cause) {
    throw new Error('The upstream returned an invalid URL.', { cause })
  }
  if (url.protocol !== 'http:') {
    throw new UpstreamImageError(
      'UPSTREAM_RESPONSE',
      'The test provider permits only HTTP download URLs.'
    )
  }
  return url.href
}

/**
 * A test-only provider whose image "upstream" returns a short-lived URL. The
 * download never forwards the image API credential and is restricted to hosts
 * explicitly listed in the test environment.
 */
export function createTestUrlImageProvider(env: NodeJS.ProcessEnv): ImageProvider {
  const hosts = allowedHosts(env)
  return {
    id: TEST_URL_PROVIDER_ID,
    defaultBaseUrl: 'http://127.0.0.1',
    models: new Map([[TEST_IMAGE_MODEL, capabilities]]),
    nativeVariables: {},
    validateConfig(): ReturnType<ImageProvider['validateConfig']> {
      if (hosts.length === 0) {
        return {
          success: false,
          error: new PublicImageError(
            'INVALID_INPUT',
            'The test provider has no allowed download host.',
            `Set ${TEST_ALLOWED_DOWNLOAD_VARIABLE}.`
          ),
        }
      }
      return { success: true, data: undefined }
    },
    preflight(): ReturnType<ImageProvider['preflight']> {
      return { success: true, data: { model: TEST_IMAGE_MODEL } }
    },
    async loadTransport(): Promise<(job: ResolvedImageJob) => Promise<NormalizedImage>> {
      return async (job) => {
        job.signal.throwIfAborted()
        const fetchBounded = createImageFetch({
          signal: job.signal,
          ...(job.capabilities.limits?.maxResponseBodyBytes !== undefined && {
            maxResponseBodyBytes: job.capabilities.limits.maxResponseBodyBytes,
          }),
        })
        const data = await fetchBounded(job.config.baseUrl, { signal: job.signal })
        if (!data.ok) {
          throw classifyImageStatus(data.status)
        }
        const payload: unknown = await data.json()
        const url =
          typeof payload === 'object' && payload !== null && 'url' in payload
            ? Reflect.get(payload, 'url')
            : undefined
        if (typeof url !== 'string') {
          throw new UpstreamImageError('UPSTREAM_RESPONSE', 'The test upstream returned no URL.')
        }
        const target = downloadUrl(url)
        const parsed = new URL(target)
        if (!hosts.includes(parsed.hostname.toLowerCase())) {
          throw new UpstreamImageError(
            'UPSTREAM_RESPONSE',
            'The test provider refuses this download host.'
          )
        }
        // Deliberately no Authorization header: download credentials are not forwarded.
        const response = await fetchBounded(target, { signal: job.signal })
        const bytes = Buffer.from(await response.arrayBuffer())
        return normalizeImage(bytes, {
          ...(job.capabilities.limits?.maxImageBytes !== undefined && {
            maxImageBytes: job.capabilities.limits.maxImageBytes,
          }),
        })
      }
    },
    classifyError(error: unknown): Error {
      if (error instanceof UpstreamImageError) {
        return new PublicImageError(
          error.code,
          error.message,
          'Retry the request or check the test endpoint.'
        )
      }
      return error instanceof Error ? error : new Error('Test image request failed')
    },
  }
}

/** Bind the test provider through the same registry path used in production. */
export function testProviderConfig(
  endpoint: string,
  outputDir: string,
  allowedHost = '127.0.0.1'
): NodeJS.ProcessEnv {
  return {
    IMAGE_PROVIDER: TEST_URL_PROVIDER_ID,
    IMAGE_MODEL: TEST_IMAGE_MODEL,
    IMAGE_API_KEY: 'test-url-key',
    IMAGE_API_BASE_URL: endpoint,
    IMAGE_OUTPUT_DIR: outputDir,
    [TEST_ALLOWED_DOWNLOAD_VARIABLE]: allowedHost,
  }
}
