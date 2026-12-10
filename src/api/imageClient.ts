import type {
  ImageMimeType,
  InstanceConfig,
  LoadedImageReference,
  NormalizedImage,
  OutputPlan,
  ReferenceImage,
} from '../types/image.js'
import type {
  AspectRatio,
  GenerateImageRequest,
  ImageOutputFormat,
  ImageQuality,
  ImageSize,
} from '../types/mcp.js'
import type { Result } from '../types/result.js'
import type { ConfigError, GeminiAPIError, ImageAPIError, NetworkError } from '../utils/errors.js'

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
  readonly referenceByteLengths: readonly number[]
}

type NativeImageParams = Readonly<Record<string, unknown>>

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
  readonly nativeVariables: Readonly<Record<string, string>>
  validateConfig(config: InstanceConfig): Result<void, ConfigError>
  preflight(
    config: InstanceConfig,
    capabilities: ModelCapabilities,
    input: ImageJobPreflight
  ): Result<NativeImageParams, Error>
  loadTransport(): Promise<(job: ResolvedImageJob) => Promise<NormalizedImage>>
  classifyError(error: unknown): Error
}

export interface ImageProviderBinding {
  readonly config: InstanceConfig
  readonly capabilities: ModelCapabilities
  readonly nativeVariables: readonly string[]
  preflight(input: ImageJobPreflight): Result<NativeImageParams, Error>
  execute(job: Omit<ResolvedImageJob, 'config' | 'capabilities'>): Promise<NormalizedImage>
}

export interface ImageGenerationMetadata {
  model: string
  prompt: string
  mimeType: string
  timestamp: Date
  inputImageProvided: boolean
  provider?: string
  modelVersion?: string
  responseId?: string
  revisedPrompt?: string
}

export interface ImageApiParams {
  prompt: string
  signal?: AbortSignal
  inputImages?: ReferenceImage[]
  aspectRatio?: AspectRatio
  imageSize?: ImageSize
  useGoogleSearch?: boolean
  transparentBackground?: boolean
  preferredOutputFormat?: ImageOutputFormat
  quality?: ImageQuality
}

export interface GeneratedImageResult {
  imageData: Buffer
  metadata: ImageGenerationMetadata
}

export interface ImageClient {
  generateImage(
    params: ImageApiParams
  ): Promise<Result<GeneratedImageResult, GeminiAPIError | ImageAPIError | NetworkError>>
}
