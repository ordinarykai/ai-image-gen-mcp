import { readFileSync } from 'node:fs'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import {
  CallToolRequestSchema,
  type CallToolResult,
  ListToolsRequestSchema,
  type ListToolsResult,
} from '@modelcontextprotocol/sdk/types.js'
import type { ImageProviderBinding, ModelCapabilities } from '../api/imageClient.js'
import { assertInlineBudget, measureInlineRequestFromDescriptors } from '../api/inputImages.js'
import {
  createOutputPlan,
  preflightReference,
  publishImage,
  readAdmittedReference,
} from '../business/fileManager.js'
import {
  createGenerateImageSchema,
  validateGenerateImageRequest,
} from '../business/inputValidator.js'
import { RequestBudget, type RequestLease } from '../business/requestBudget.js'
import {
  buildErrorResponse,
  buildPublicImageError,
  buildPublishedImageResponse,
} from '../business/responseBuilder.js'
import type { LoadedImageReference, ReferenceDescriptor } from '../types/image.js'
import { IMAGE_REQUEST_TIMEOUT_MS, MAX_IMAGE_SIZE } from '../types/image.js'
import type { GenerateImageRequest, MCPServerConfig, McpToolResponse } from '../types/mcp.js'
import { unwrapOrThrow } from '../types/result.js'
import {
  FileOperationError,
  InputValidationError,
  PublicImageError,
  SecurityError,
  toError,
} from '../utils/errors.js'
import {
  createProductionImageProviderRegistry,
  type ImageProviderRegistry,
} from './imageProviderRegistry.js'

function readPackageVersion(): string {
  const manifest: unknown = JSON.parse(
    readFileSync(new URL('../../package.json', import.meta.url), 'utf8')
  )
  if (
    typeof manifest === 'object' &&
    manifest !== null &&
    'version' in manifest &&
    typeof manifest.version === 'string'
  ) {
    return manifest.version
  }
  throw new Error('package.json does not declare a string version')
}

const PACKAGE_VERSION = readPackageVersion()
const DEFAULT_CONFIG: MCPServerConfig = {
  name: 'ai-image-gen-mcp-server',
  version: PACKAGE_VERSION,
  defaultOutputDir: './image',
}
function validateModelCapabilities(
  capabilities: ModelCapabilities,
  request: GenerateImageRequest
): void {
  const operation = request.inputImagePaths ? 'edit' : 'generate'
  const rules = capabilities[operation]
  if (!rules) {
    throw new PublicImageError(
      'UNSUPPORTED_OPTION',
      'This operation is unavailable.',
      'Use a model that supports this operation.'
    )
  }
  const imageSize = request.imageSize
  const ratio = request.aspectRatio
  const format = request.outputFormat
  const unsupported = [
    imageSize !== undefined &&
      !rules.imageSizes.includes(imageSize) &&
      !(rules.allowsPixelSize && /^[1-9][0-9]*x[1-9][0-9]*$/u.test(imageSize)),
    ratio !== undefined && !rules.aspectRatios.includes(ratio),
    format !== undefined && !rules.outputFormats.includes(format),
    request.transparentBackground === true && !rules.transparentBackground,
    request.useGoogleSearch === true && !rules.googleSearch,
    request.transparentBackground === true && format === 'jpeg',
  ].some(Boolean)
  if (unsupported) {
    throw new PublicImageError(
      'UNSUPPORTED_OPTION',
      'The image options are unavailable for this operation.',
      'Select supported values from tools/list.'
    )
  }
}

function schemaFor(capabilities: ModelCapabilities): ReturnType<typeof createGenerateImageSchema> {
  return createGenerateImageSchema(capabilities)
}

function imageFormat(request: GenerateImageRequest): 'png' | 'jpeg' | undefined {
  if (request.outputFormat) {
    return request.outputFormat
  }
  if (request.fileName && /\.jpe?g$/iu.test(request.fileName)) {
    return 'jpeg'
  }
  if (request.fileName && /\.png$/iu.test(request.fileName)) {
    return 'png'
  }
  return undefined
}

export class MCPServerImpl {
  private readonly registry: ImageProviderRegistry
  private readonly binding: ImageProviderBinding
  private readonly budget = new RequestBudget()

  constructor(
    private readonly config: Partial<MCPServerConfig> = {},
    binding?: ImageProviderBinding,
    registry?: ImageProviderRegistry
  ) {
    this.registry = registry ?? createProductionImageProviderRegistry()
    this.binding = binding ?? this.registry.bind(process.env)
  }

  getServerInfo(): { name: string; version: string } {
    return {
      name: this.config.name ?? DEFAULT_CONFIG.name,
      version: this.config.version ?? DEFAULT_CONFIG.version,
    }
  }

  getToolsList(): ListToolsResult {
    return {
      tools: [
        {
          name: 'generate_image',
          description:
            'Generate an image from the complete prompt or edit ordered reference images, then save it as a local file.',
          inputSchema: schemaFor(this.binding.capabilities),
        },
      ],
    }
  }

  async callTool(name: string, args: unknown, signal?: AbortSignal): Promise<McpToolResponse> {
    try {
      if (name !== 'generate_image') {
        throw new PublicImageError('INVALID_INPUT', 'Unknown tool.', 'Use generate_image.')
      }
      return await this.generateImage(args, signal)
    } catch (error) {
      signal?.throwIfAborted()
      const failure = error instanceof Error ? error : toError(error)
      if (failure instanceof PublicImageError) {
        return buildPublicImageError({
          code: failure.code,
          message: failure.message,
          suggestion: failure.suggestion,
          ...(failure.details && { details: failure.details }),
        })
      }
      if (
        failure instanceof SecurityError ||
        failure instanceof InputValidationError ||
        failure instanceof FileOperationError
      ) {
        return buildPublicImageError({
          code: 'INVALID_INPUT',
          message: 'The reference image could not be used.',
          suggestion: 'Provide a valid, stable local image and retry.',
        })
      }
      return buildErrorResponse(failure)
    }
  }

  private async generateImage(args: unknown, callerSignal?: AbortSignal): Promise<McpToolResponse> {
    const start = performance.now()
    callerSignal?.throwIfAborted()
    const validated = unwrapOrThrow(
      validateGenerateImageRequest(args, this.binding.capabilities, this.binding.nativeVariables)
    )
    validateModelCapabilities(this.binding.capabilities, validated.request)
    const request = validated.request
    const format = imageFormat(request)
    const output = createOutputPlan({
      outputDir: this.binding.config.outputDir,
      ...(request.fileName && { fileName: request.fileName }),
      ...(format && { outputFormat: format }),
      provider: this.binding.config.provider,
      model: this.binding.config.model,
    })
    const reservation = this.budget.reserve({
      ...(callerSignal && { signal: callerSignal }),
      timeoutMs: IMAGE_REQUEST_TIMEOUT_MS,
    })
    let lease: RequestLease | undefined
    try {
      const inputPaths = request.inputImagePaths ?? []
      const allowedMimeTypes =
        validated.operation === 'edit'
          ? (this.binding.capabilities.edit?.referenceMimeTypes ?? [])
          : []
      // Metadata-only preflight: no reference bytes are read before admission.
      const descriptors: ReferenceDescriptor[] = []
      for (const [index, inputPath] of inputPaths.entries()) {
        descriptors.push(await preflightReference(inputPath, index + 1, allowedMimeTypes))
      }
      const totalBytes = descriptors.reduce((total, item) => total + item.byteLength, 0)
      if (descriptors.some((item) => item.byteLength > MAX_IMAGE_SIZE)) {
        throw new PublicImageError(
          'INPUT_LIMIT',
          'A reference image exceeds the size limit.',
          'Use fewer or smaller reference images.'
        )
      }
      const inlineBudget = this.binding.capabilities.limits?.maxRequestBodyBytes
      if (inlineBudget !== undefined) {
        const estimate = measureInlineRequestFromDescriptors(descriptors, (placeholders) => ({
          prompt: request.prompt,
          images: placeholders.map((item) => `data:${item.mimeType};base64,${item.data}`),
        }))
        unwrapOrThrow(assertInlineBudget(descriptors, inlineBudget, estimate))
      }
      lease = await reservation.admit(totalBytes)
      // Reopen and verify identity, size and actual format within the reserved budget.
      const references: LoadedImageReference[] = []
      for (const descriptor of descriptors) {
        references.push(await readAdmittedReference(descriptor))
      }
      const prepared = unwrapOrThrow(
        this.binding.preflight({
          request,
          operation: validated.operation,
          referenceByteLengths: descriptors.map((descriptor) => descriptor.byteLength),
        })
      )
      const result = await this.binding.execute({
        prompt: request.prompt,
        operation: validated.operation,
        nativeParams: prepared,
        references,
        output,
        ...(request.outputFormat && { outputFormat: request.outputFormat }),
        signal: lease.signal,
      })
      lease.signal.throwIfAborted()
      const target = Object.values(output.targets).find(
        (candidate) => candidate?.mimeType === result.mimeType
      )
      if (!target) {
        throw new PublicImageError(
          'UPSTREAM_RESPONSE',
          'Image format does not match output options.',
          'Retry with a supported output format.'
        )
      }
      const processingTime = (): number =>
        Math.min(IMAGE_REQUEST_TIMEOUT_MS, Math.round(performance.now() - start))
      await publishImage(output, result.data, target.filePath, {
        signal: lease.signal,
        maxImageBytes: this.binding.capabilities.limits?.maxImageBytes ?? 32 * 1024 * 1024,
        provider: this.binding.config.provider,
        model: this.binding.config.model,
        processingTime,
      })
      return buildPublishedImageResponse({
        fileUri: target.fileUri,
        fileName: target.fileName,
        mimeType: result.mimeType,
        provider: this.binding.config.provider,
        model: this.binding.config.model,
        processingTime: processingTime(),
      })
    } finally {
      lease?.release()
      if (!lease) {
        reservation.release()
      }
    }
  }

  initialize(): Server {
    const server = new Server(this.getServerInfo(), { capabilities: { tools: {} } })
    server.setRequestHandler(
      ListToolsRequestSchema,
      async (): Promise<ListToolsResult> => this.getToolsList()
    )
    server.setRequestHandler(
      CallToolRequestSchema,
      async (request, { signal }): Promise<CallToolResult> => {
        const result = await this.callTool(request.params.name, request.params.arguments, signal)
        return { content: result.content, isError: result.isError }
      }
    )
    return server
  }
}

export function createMCPServer(
  config: Partial<MCPServerConfig> = {},
  binding?: ImageProviderBinding,
  registry?: ImageProviderRegistry
): MCPServerImpl {
  return new MCPServerImpl(config, binding, registry)
}
