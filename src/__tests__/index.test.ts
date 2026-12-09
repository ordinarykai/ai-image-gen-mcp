import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { describe, expect, it } from 'vitest'

describe('package entry point', () => {
  const projectRoot = fileURLToPath(new URL('../..', import.meta.url))

  it('directs the former skills installer to the standalone repository', () => {
    const result = spawnSync(process.execPath, ['dist/index.js', 'skills', 'install', '--help'], {
      cwd: projectRoot,
      encoding: 'utf8',
      timeout: 5000,
    })

    expect(result.error).toBeUndefined()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('https://github.com/ordinarykai/skills')
  })

  it('serves MCP over stdio without loading provider SDKs before the first tool call', async () => {
    const blockProviderImports = `
      import { registerHooks } from 'node:module'
      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === 'openai' || specifier === '@google/genai') {
            throw new Error('Provider SDK loaded before an image request: ' + specifier)
          }
          return nextResolve(specifier, context)
        },
      })
    `
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [
        '--import',
        `data:text/javascript,${encodeURIComponent(blockProviderImports)}`,
        'dist/index.js',
      ],
      cwd: projectRoot,
      stderr: 'pipe',
    })
    const client = new Client({ name: 'entry-point-test', version: '1.0.0' })

    try {
      await client.connect(transport)
      const { tools } = await client.listTools()

      expect(tools.map(({ name }) => name)).toEqual(['generate_image'])
    } finally {
      await client.close()
    }
  })
})
