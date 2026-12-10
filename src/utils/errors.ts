/** Narrow an unknown thrown value to an Error without asserting over it. */
export function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value))
}

export type PublicErrorCode =
  | 'INTERNAL_ERROR'
  | 'INVALID_INPUT'
  | 'UNSUPPORTED_OPTION'
  | 'INPUT_LIMIT'
  | 'BUSY'
  | 'TIMEOUT'
  | 'UPSTREAM_AUTH'
  | 'UPSTREAM_RATE_LIMIT'
  | 'UPSTREAM_FAILURE'
  | 'UPSTREAM_RESPONSE'
  | 'FILE_WRITE_FAILED'

/** @public A short, structured error intended for an MCP client. */
export class PublicImageError extends Error {
  constructor(
    readonly code: PublicErrorCode,
    message: string,
    readonly suggestion: string,
    readonly details?: Readonly<Record<string, unknown>>
  ) {
    super(message)
  }
}

abstract class BaseError extends Error {
  abstract readonly code: string
  abstract readonly suggestion: string
  readonly timestamp: string
  readonly context: Record<string, unknown> | undefined

  constructor(message: string, context?: Record<string, unknown>, options?: ErrorOptions) {
    super(message, options)
    this.name = this.constructor.name
    this.timestamp = new Date().toISOString()
    this.context = context
  }
}

export class InputValidationError extends BaseError {
  readonly code = 'INPUT_VALIDATION_ERROR'

  constructor(
    message: string,
    public readonly suggestion: string,
    options?: ErrorOptions
  ) {
    super(message, undefined, options)
  }
}

/** A reference diagnosis whose message and suggestion are safe to show to the caller. */
export class ReferenceInputError extends InputValidationError {
  constructor(
    readonly inputIndex: number,
    message: string,
    suggestion: string,
    options?: ErrorOptions
  ) {
    super(`Reference ${inputIndex}: ${message}`, suggestion, options)
  }
}

export class ConfigError extends BaseError {
  readonly code = 'CONFIG_ERROR'

  constructor(
    message: string,
    public readonly suggestion: string
  ) {
    super(message)
  }
}

export class SecurityError extends Error {
  override readonly name = 'SecurityError'
}
