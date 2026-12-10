#!/usr/bin/env node

if (process.argv[2] === 'skills') {
  console.error(
    'Agent Skills have moved. Installation instructions: https://github.com/ordinarykai/skills'
  )
  process.exit(1)
} else {
  await import('./server-main.js')
}

export { createMCPServer, MCPServerImpl } from './server/mcpServer.js'
export type { MCPServerConfig } from './types/mcp.js'
