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

export class FileOperationError extends BaseError {
  readonly code = 'FILE_OPERATION_ERROR'

  get suggestion(): string {
    const message = this.message.toLowerCase()

    if (
      message.includes('permission') ||
      message.includes('eacces') ||
      message.includes('access denied')
    ) {
      return 'Check file and directory permissions for the output path'
    }
    if (message.includes('space') || message.includes('enospc') || message.includes('disk full')) {
      return 'Free up disk space or choose a different output directory'
    }
    if (
      message.includes('enoent') ||
      message.includes('no such file') ||
      message.includes('not found')
    ) {
      return 'Ensure the output directory exists and is accessible'
    }
    if (
      message.includes('emfile') ||
      message.includes('too many') ||
      message.includes('file descriptor')
    ) {
      return 'Close unused files or restart the application to free file handles'
    }
    if (message.includes('readonly') || message.includes('read-only')) {
      return 'Choose a writable directory for file output'
    }

    return 'Check file system permissions and available disk space'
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
