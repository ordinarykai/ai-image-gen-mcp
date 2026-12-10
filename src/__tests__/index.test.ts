import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { describe, expect, it } from 'vitest'

describe('package entry point', () => {
  const projectRoot = fileURLToPath(new URL('../..', import.meta.url))

  it.each([
    [{ IMAGE_MODEL: undefined }, 'IMAGE_MODEL', 'Set IMAGE_MODEL to a non-empty model identifier'],
    [{ IMAGE_MODEL: '  ' }, 'IMAGE_MODEL'],
    [{ IMAGE_API_KEY: '' }, 'IMAGE_API_KEY'],
    [{ IMAGE_API_BASE_URL: 'https://user@host/v1' }, 'IMAGE_API_BASE_URL'],
    [{ IMAGE_QUALITY: 'private-setting' }, 'IMAGE_QUALITY', 'Remove IMAGE_QUALITY'],
    [{ SKIP_PROMPT_ENHANCEMENT: '' }, 'SKIP_PROMPT_ENHANCEMENT', 'Remove SKIP_PROMPT_ENHANCEMENT'],
    [{ GEMINI_THINKING_LEVEL: 'high' }, 'GEMINI_THINKING_LEVEL', 'Remove GEMINI_THINKING_LEVEL'],
    [
      { OPENAI_IMAGE_QUALITY: 'private-setting' },
      'OPENAI_IMAGE_QUALITY',
      'Use a value supported by the model profile or omit the variable.',
    ],
    [{ IMAGE_MODEL: 'relay' }, 'IMAGE_MODEL_PROFILE'],
    [{ IMAGE_MODEL_PROFILE: 'gpt-image-2.6-sunburst' }, 'IMAGE_MODEL_PROFILE'],
  ])('rejects invalid startup configuration %j', (overrides, setting, suggestion) => {
    const env = { ...process.env }
    for (const name of Object.keys(env)) {
      if (/^(IMAGE_|OPENAI_IMAGE_|GEMINI_THINKING_|SEEDREAM_OPTIMIZE_|SKIP_PROMPT_)/.test(name)) {
        delete env[name]
      }
    }
    Object.assign(env, {
      IMAGE_MODEL: 'gpt-image-2.6-flare',
      IMAGE_API_KEY: 'test-key',
      ...overrides,
    })
    const result = spawnSync(process.execPath, ['dist/index.js'], {
      cwd: projectRoot,
      env,
      encoding: 'utf8',
      timeout: 5000,
    })

    expect(result.error).toBeUndefined()
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain(setting)
    expect(Buffer.byteLength(result.stderr)).toBeLessThanOrEqual(2048)
    if (suggestion) {
      expect(result.stderr).toContain(suggestion)
      expect(result.stderr.trim().split(/\r?\n/u)).toHaveLength(1)
      expect(result.stderr).not.toContain('errorStack')
    }
    expect(result.stderr).not.toContain('private-setting')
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
      env: {
        ...process.env,
        IMAGE_MODEL: 'gpt-image-2.6-flare',
        IMAGE_API_KEY: 'test-key',
      },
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
