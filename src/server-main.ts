import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { MCPServerImpl } from './server/mcpServer.js'
import { toError } from './utils/errors.js'
import { Logger } from './utils/logger.js'

const logger = new Logger()

try {
  const server = new MCPServerImpl().initialize()
  await server.connect(new StdioServerTransport())
  logger.info('mcp-startup', 'Image Generator MCP Server started successfully')
} catch (error) {
  logger.error('mcp-startup', 'Failed to start MCP server', toError(error))
  process.exit(1)
}
