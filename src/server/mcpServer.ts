import { readFileSync } from 'node:fs'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import {
  CallToolRequestSchema,
  type CallToolResult,
  ListToolsRequestSchema,
  type ListToolsResult,
} from '@modelcontextprotocol/sdk/types.js'
import type { ImageProviderBinding, ModelCapabilities } from '../api/imageClient.js'
import {
  createOutputPlan,
  preflightReference,
  publishImage,
  readAdmittedReference,
} from '../business/fileManager.js'
import { preflightInlineReference, readInlineReference } from '../business/inlineReferences.js'
import {
  createGenerateImageSchema,
  validateGenerateImageRequest,
} from '../business/inputValidator.js'
import { RequestBudget } from '../business/requestBudget.js'
import type {
  ImageMimeType,
  LoadedImageReference,
  OutputPlan,
  ReferenceDescriptor,
} from '../types/image.js'
import {
  IMAGE_REQUEST_TIMEOUT_MS,
  MAX_IMAGE_SIZE,
  MAX_OUTPUT_IMAGE_BYTES,
  MAX_TOTAL_REFERENCE_BYTES,
} from '../types/image.js'
import type {
  GenerateImageRequest,
  ImageOutputFormat,
  MCPServerConfig,
  McpToolResponse,
} from '../types/mcp.js'
import { unwrapOrThrow } from '../types/result.js'
import { PublicImageError } from '../utils/errors.js'
import { ErrorHandler } from './errorHandler.js'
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
}

function referenceBytes(
  descriptors: readonly Pick<ReferenceDescriptor, 'byteLength'>[],
  limits: ModelCapabilities['limits']
): number {
  const totalBytes = descriptors.reduce((total, item) => total + item.byteLength, 0)
  const maxReference = Math.min(MAX_IMAGE_SIZE, limits?.maxReferenceBytes ?? MAX_IMAGE_SIZE)
  const maxTotal = Math.min(
    MAX_TOTAL_REFERENCE_BYTES,
    limits?.maxTotalReferenceBytes ?? MAX_TOTAL_REFERENCE_BYTES
  )
  if (totalBytes > maxTotal || descriptors.some((item) => item.byteLength > maxReference)) {
    throw new PublicImageError(
      'INPUT_LIMIT',
      'Reference images exceed the request size limit.',
      'Use fewer or smaller reference images.'
    )
  }
  return totalBytes
}

async function describeReferences(
  request: GenerateImageRequest,
  allowedMimeTypes: readonly ImageMimeType[],
  signal: AbortSignal
): Promise<(ReferenceDescriptor | ReturnType<typeof preflightInlineReference>)[]> {
  if (request.inputImages) {
    return request.inputImages.map(preflightInlineReference)
  }
  const descriptors: ReferenceDescriptor[] = []
  for (const [index, inputPath] of (request.inputImagePaths ?? []).entries()) {
    descriptors.push(await preflightReference(inputPath, index + 1, allowedMimeTypes, signal))
  }
  return descriptors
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
          inputSchema: createGenerateImageSchema(this.binding.capabilities),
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
      return ErrorHandler.handleImageError(error, {}, this.binding.config)
    }
  }

  private planImageOutput(
    request: GenerateImageRequest,
    mimeTypes: readonly ImageMimeType[],
    defaultOutputFormat?: ImageOutputFormat
  ): OutputPlan {
    return createOutputPlan({
      outputDir: this.binding.config.outputDir,
      ...(request.fileName && { fileName: request.fileName }),
      ...(request.outputFormat && { outputFormat: request.outputFormat }),
      ...(defaultOutputFormat && { defaultOutputFormat }),
      responseMimeTypes: request.transparentBackground
        ? mimeTypes.filter((mimeType) => mimeType === 'image/png')
        : mimeTypes,
      provider: this.binding.config.provider,
      model: this.binding.config.model,
    })
  }

  private async generateImage(args: unknown, callerSignal?: AbortSignal): Promise<McpToolResponse> {
    const reservation = this.budget.reserve({
      ...(callerSignal && { signal: callerSignal }),
    })
    try {
      const validated = unwrapOrThrow(
        validateGenerateImageRequest(args, this.binding.capabilities, this.binding.nativeVariables)
      )
      const request = validated.request
      reservation.checkActive()
      const allowedMimeTypes = this.binding.capabilities.edit?.referenceMimeTypes ?? []
      const descriptors = await describeReferences(request, allowedMimeTypes, reservation.signal)
      const limits = this.binding.capabilities.limits
      const totalBytes = referenceBytes(descriptors, limits)
      reservation.checkActive()
      const prepared = unwrapOrThrow(
        this.binding.preflight({ request, operation: validated.operation, references: descriptors })
      )
      const format = request.outputFormat ?? prepared.outputFormat
      const mimeTypes = this.binding.capabilities[validated.operation]?.responseMimeTypes ?? []
      const output = this.planImageOutput(request, mimeTypes, prepared.outputFormat)
      const lease = await reservation.admit(totalBytes)
      // Reopen and verify identity, size and actual format within the reserved budget.
      const references: LoadedImageReference[] = []
      for (const descriptor of descriptors) {
        lease.checkActive()
        references.push(
          'base64' in descriptor
            ? readInlineReference(descriptor)
            : await readAdmittedReference(descriptor, lease.signal)
        )
      }
      lease.checkActive()
      const result = await this.binding.execute({
        prompt: request.prompt,
        operation: validated.operation,
        nativeParams: prepared,
        references,
        output,
        ...(format && { outputFormat: format }),
        signal: lease.signal,
      })
      lease.checkActive()
      const target = output.targets[result.mimeType]
      if (!target) {
        throw new PublicImageError(
          'UPSTREAM_RESPONSE',
          'Image format does not match output options.',
          'Retry with a supported output format.'
        )
      }
      const processingTime = (): number =>
        Math.min(IMAGE_REQUEST_TIMEOUT_MS, Math.round(performance.now() - lease.startedAt))
      return await publishImage(output, result, target.filePath, {
        signal: lease.signal,
        checkActive: lease.checkActive,
        maxImageBytes: limits?.maxImageBytes ?? MAX_OUTPUT_IMAGE_BYTES,
        ...(request.transparentBackground && { transparentBackground: true }),
        provider: this.binding.config.provider,
        model: this.binding.config.model,
        processingTime,
      })
    } catch (error) {
      reservation.checkActive()
      throw error
    } finally {
      reservation.release()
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
