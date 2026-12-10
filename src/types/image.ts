import type { ImageProvider } from './mcp.js'

export type ImageMimeType = 'image/png' | 'image/jpeg' | 'image/webp'

/** @public Shared resource limits for input, transport, decoded output, and request lifetime. */
export const MAX_IMAGE_SIZE = 10 * 1024 * 1024
/** @public */
export const MAX_RESPONSE_BYTES = 48 * 1024 * 1024
/** @public */
export const MAX_OUTPUT_IMAGE_BYTES = 32 * 1024 * 1024
/** @public */
export const IMAGE_REQUEST_TIMEOUT_MS = 300_000

export interface NormalizedImage {
  readonly data: Buffer
  readonly mimeType: ImageMimeType
}

/** @public A MIME-bound target is preflighted before an upstream image call. */
export interface OutputTarget {
  readonly filePath: string
  readonly fileUri: string
  readonly fileName: string
  readonly mimeType: ImageMimeType
}

/** @public Output targets are bound to a single provider/model request. */
export interface OutputPlan {
  readonly directory: string
  readonly targets: Readonly<Partial<Record<ImageMimeType, OutputTarget>>>
}

export interface InstanceConfig {
  readonly provider: string
  readonly model: string
  readonly capabilityProfile: string
  readonly apiKey: string
  readonly baseUrl: string
  readonly outputDir: string
  readonly nativeOptions: Readonly<Record<string, string>>
}

export interface LoadedImageReference {
  readonly data: Buffer
  readonly mimeType: ImageMimeType
  readonly hasAlpha?: boolean
}

/**
 * @public Metadata captured from an open handle before budget admission. Only
 * descriptors travel through the queue; image bytes are read after admission.
 */
export interface ReferenceDescriptor {
  /** One-based position of the reference in the caller's ordered array. */
  readonly inputIndex: number
  /** Resolved real path, used to reopen the exact file after admission. */
  readonly absolutePath: string
  /** MIME types the bound operation permits for this reference. */
  readonly allowedMimeTypes: readonly ImageMimeType[]
  /** Device and inode identity (and size) used to detect replacement. */
  readonly identity: string
  readonly byteLength: number
}

export interface ReferenceImage {
  data: Buffer | string
  mimeType: string
}

export const MAX_INPUT_IMAGES = {
  gemini: 14,
  openai: 16,
  seedream: 10,
} as const satisfies Record<ImageProvider, number>
