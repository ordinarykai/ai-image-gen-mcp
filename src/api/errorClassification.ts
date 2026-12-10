type UpstreamImageErrorCode =
  | 'UPSTREAM_AUTH'
  | 'UPSTREAM_RATE_LIMIT'
  | 'UPSTREAM_FAILURE'
  | 'UPSTREAM_RESPONSE'

export class UpstreamImageError extends Error {
  constructor(
    readonly code: UpstreamImageErrorCode,
    message: string,
    readonly statusCode?: number
  ) {
    super(message)
  }
}

export function classifyImageStatus(status: number): UpstreamImageError {
  if (status === 401 || status === 403) {
    return new UpstreamImageError('UPSTREAM_AUTH', 'The image endpoint refused access.', status)
  }
  if (status === 429) {
    return new UpstreamImageError(
      'UPSTREAM_RATE_LIMIT',
      'The image endpoint rate limited the request.',
      status
    )
  }
  return new UpstreamImageError(
    'UPSTREAM_FAILURE',
    'The image endpoint rejected the request.',
    status
  )
}

export function extractStatusCode(error: unknown): number | undefined {
  if (error && typeof error === 'object' && 'status' in error) {
    const { status } = error
    return typeof status === 'number' ? status : undefined
  }
  return undefined
}
