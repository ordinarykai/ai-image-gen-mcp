export type ImageOutputFormat = 'png' | 'jpeg'

export type ImageProvider = 'gemini' | 'openai' | 'seedream'

export const GEMINI_IMAGE_MODEL = 'gemini-nano-banana-3'

export interface GenerateImageRequest {
  readonly prompt: string
  readonly fileName?: string
  readonly inputImagePaths?: readonly string[]
  readonly imageSize?: string
  readonly aspectRatio?: string
  readonly transparentBackground?: boolean
  readonly outputFormat?: ImageOutputFormat
  readonly useGoogleSearch?: boolean
}

export interface MCPServerConfig {
  name: string
  version: string
  defaultOutputDir: string
}

type McpContent = {
  type: 'text'
  text: string
}

export interface McpToolResponse {
  content: McpContent[]
  isError?: boolean
}
