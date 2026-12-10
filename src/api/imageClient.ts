import type {
  ImageMimeType,
  InstanceConfig,
  LoadedImageReference,
  NormalizedImage,
  OutputPlan,
  ReferenceDescriptor,
} from '../types/image.js'
import type { GenerateImageRequest, ImageOutputFormat } from '../types/mcp.js'
import type { Result } from '../types/result.js'
import type { ConfigError } from '../utils/errors.js'
import type { UpstreamRequestContext } from './upstreamDiagnostics.js'

type ImageOperation = 'generate' | 'edit'

interface OperationCapabilities {
  readonly imageSizes: readonly string[]
  readonly allowsPixelSize?: boolean
  readonly aspectRatios: readonly string[]
  readonly outputFormats: readonly ImageOutputFormat[]
  readonly responseMimeTypes: readonly ImageMimeType[]
  readonly transparentBackground: boolean
  readonly googleSearch: boolean
}

/** @public Used by the platform capability modules during migration. */
export interface ModelCapabilities {
  readonly generate?: OperationCapabilities
  readonly edit?: OperationCapabilities & {
    readonly maxReferences: number
    readonly referenceMimeTypes: readonly ImageMimeType[]
  }
  readonly limits?: {
    readonly maxReferenceBytes?: number
    readonly maxTotalReferenceBytes?: number
    readonly maxRequestBodyBytes?: number
    readonly maxResponseBodyBytes?: number
    readonly maxImageBytes?: number
  }
  readonly nativeOptions: Readonly<
    Record<string, { readonly values: readonly string[]; readonly defaultValue?: string }>
  >
}

export interface ImageJobPreflight {
  readonly request: GenerateImageRequest
  readonly operation: ImageOperation
  readonly references: readonly Pick<ReferenceDescriptor, 'byteLength' | 'mimeType'>[]
}

type NativeImageParams = Readonly<Record<string, unknown>> & {
  /** The effective output format, when preflight can determine it. */
  readonly outputFormat?: ImageOutputFormat
}

/** @public Execution contract for the platform adapters. */
export interface ResolvedImageJob {
  readonly config: InstanceConfig
  readonly capabilities: ModelCapabilities
  readonly prompt: string
  readonly operation: ImageOperation
  readonly nativeParams: NativeImageParams
  readonly references: readonly LoadedImageReference[]
  readonly output: OutputPlan
  readonly outputFormat?: ImageOutputFormat
  readonly signal: AbortSignal
}

/** @public A platform loads its transport only when a validated job is executed. */
export interface ImageProvider {
  readonly id: string
  readonly defaultBaseUrl: string
  readonly models: ReadonlyMap<string, ModelCapabilities>
  readonly modelProfiles?: ReadonlyMap<string, string>
  /** Maps environment variables to model-native option keys, including `quality` when supported. */
  readonly nativeVariables: Readonly<Record<string, string>>
  validateConfig(config: InstanceConfig): Result<void, ConfigError>
  preflight(
    config: InstanceConfig,
    capabilities: ModelCapabilities,
    input: ImageJobPreflight
  ): Result<NativeImageParams, Error>
  loadTransport(): Promise<(job: ResolvedImageJob) => Promise<NormalizedImage>>
  classifyError(error: unknown, context?: UpstreamRequestContext): Error
}

export interface ImageProviderBinding {
  readonly config: InstanceConfig
  readonly capabilities: ModelCapabilities
  readonly nativeVariables: ImageProvider['nativeVariables']
  preflight(input: ImageJobPreflight): Result<NativeImageParams, Error>
  execute(job: Omit<ResolvedImageJob, 'config' | 'capabilities'>): Promise<NormalizedImage>
}
