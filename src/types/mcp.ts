import type { ImageMimeType } from './image.js'

export type ImageOutputFormat = 'png' | 'jpeg'

export interface InlineImageReference {
  readonly mimeType: ImageMimeType
  readonly data: string
}

export interface GenerateImageRequest {
  readonly prompt: string
  readonly fileName?: string
  readonly inputImagePaths?: readonly string[]
  readonly inputImages?: readonly InlineImageReference[]
  readonly imageSize?: string
  readonly aspectRatio?: string
  readonly transparentBackground?: boolean
  readonly outputFormat?: ImageOutputFormat
  readonly useGoogleSearch?: boolean
}

export interface MCPServerConfig {
  name: string
  version: string
}

type McpContent = {
  type: 'text'
  text: string
}

export interface McpToolResponse {
  content: McpContent[]
  isError?: boolean
}
