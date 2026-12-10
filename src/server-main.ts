import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { MCPServerImpl } from './server/mcpServer.js'
import { ConfigError, toError } from './utils/errors.js'
import { Logger } from './utils/logger.js'

const logger = new Logger()

try {
  const server = new MCPServerImpl().initialize()
  await server.connect(new StdioServerTransport())
  logger.info('mcp-startup', 'Image Generator MCP Server started successfully')
} catch (error) {
  if (error instanceof ConfigError) {
    logger.error('mcp-startup', 'Failed to start MCP server', undefined, {
      errorName: error.name,
      errorMessage: error.message,
      suggestion: error.suggestion,
    })
  } else {
    logger.error('mcp-startup', 'Failed to start MCP server', toError(error))
  }
  process.exit(1)
}
