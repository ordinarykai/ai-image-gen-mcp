import { PublicImageError } from '../utils/errors.js'
import {
  asRecord,
  summarizeUpstreamError,
  type UpstreamDiagnostics,
  type UpstreamRequestContext,
} from './upstreamDiagnostics.js'

type UpstreamImageErrorCode =
  | 'UPSTREAM_AUTH'
  | 'UPSTREAM_RATE_LIMIT'
  | 'UPSTREAM_FAILURE'
  | 'UPSTREAM_RESPONSE'

export class UpstreamImageError extends Error {
  constructor(
    readonly code: UpstreamImageErrorCode,
    message: string,
    readonly statusCode?: number,
    readonly diagnostics?: UpstreamDiagnostics
  ) {
    super(message)
  }
}

export function classifyImageStatus(
  status: number,
  diagnostics?: UpstreamDiagnostics
): UpstreamImageError {
  if (status === 401 || status === 403) {
    return new UpstreamImageError(
      'UPSTREAM_AUTH',
      'The image endpoint refused access.',
      status,
      diagnostics
    )
  }
  if (status === 429) {
    return new UpstreamImageError(
      'UPSTREAM_RATE_LIMIT',
      'The image endpoint rate limited the request.',
      status,
      diagnostics
    )
  }
  return new UpstreamImageError(
    'UPSTREAM_FAILURE',
    'The image endpoint rejected the request.',
    status,
    diagnostics
  )
}

const NETWORK_CODES = new Set([
  'EAI_AGAIN',
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET',
])

export function classifyNetworkFailure(error: unknown): UpstreamImageError {
  const record = asRecord(error)
  const codes = [asRecord(record?.['cause'])?.['code'], record?.['code'], record?.['status']]
  const networkCode = codes.find(
    (code): code is string => typeof code === 'string' && NETWORK_CODES.has(code)
  )
  return new UpstreamImageError(
    'UPSTREAM_FAILURE',
    'The image endpoint could not be reached.',
    undefined,
    networkCode ? { networkCode } : undefined
  )
}

export function classifyProviderError(
  error: unknown,
  context?: UpstreamRequestContext
): Error | undefined {
  if (error instanceof UpstreamImageError || error instanceof PublicImageError) {
    return error
  }
  const record = asRecord(error)
  const cause = record?.['cause']
  if (cause instanceof UpstreamImageError) {
    return cause
  }
  const status = record?.['status']
  if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599) {
    // SDK exception messages may include the serialized body. Read its structured error only.
    return classifyImageStatus(status, summarizeUpstreamError(record?.['error'], context))
  }
  const network = classifyNetworkFailure(error)
  return network.diagnostics ? network : undefined
}
