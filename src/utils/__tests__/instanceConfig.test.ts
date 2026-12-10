import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { unwrapOrThrow } from '../../types/result.js'
import { readInstanceConfig } from '../config.js'

const env = { IMAGE_MODEL: ' relay-model ', IMAGE_API_KEY: 'test-key' }

describe('readInstanceConfig', () => {
  it('reads common settings and preserves the deployment identifier', () => {
    expect(
      unwrapOrThrow(
        readInstanceConfig({
          ...env,
          IMAGE_MODEL_PROFILE: ' flare ',
          IMAGE_API_BASE_URL: 'http://127.0.0.1:3456/custom/v1/',
        })
      )
    ).toEqual({
      provider: 'openai',
      model: 'relay-model',
      apiKey: 'test-key',
      capabilityProfile: 'flare',
      baseUrl: 'http://127.0.0.1:3456/custom/v1/',
      outputDir: resolve('image'),
    })
  })

  it.each(['IMAGE_QUALITY', 'SKIP_PROMPT_ENHANCEMENT'])('diagnoses empty legacy %s', (name) => {
    expect(() => unwrapOrThrow(readInstanceConfig({ [name]: '' }))).toThrow(name)
  })

  it('requires a model and credential and measures model bytes', () => {
    expect(() => unwrapOrThrow(readInstanceConfig({}))).toThrow('IMAGE_MODEL')
    expect(() => unwrapOrThrow(readInstanceConfig({ IMAGE_MODEL: 'model' }))).toThrow(
      'IMAGE_API_KEY'
    )
    expect(() =>
      unwrapOrThrow(readInstanceConfig({ ...env, IMAGE_MODEL: '图'.repeat(43) }))
    ).toThrow('128')
    expect(
      unwrapOrThrow(readInstanceConfig({ ...env, IMAGE_MODEL: `${'图'.repeat(42)}ab` })).model
    ).toHaveLength(44)
  })

  it.each([
    '',
    '/v1',
    'ftp://host/v1',
    'https://user:secret@host/v1',
    'https://@host/v1',
    'https://host/v1?',
    'https://host/v1#',
    'https:///host/v1',
    'https://host\\path',
  ])('rejects malformed endpoints without echoing them', (baseUrl) => {
    expect(() =>
      unwrapOrThrow(readInstanceConfig({ ...env, IMAGE_API_BASE_URL: baseUrl }))
    ).toThrow(/^Invalid IMAGE_API_BASE_URL$/)
  })

  it('accepts a missing output directory and rejects a file as its parent', () => {
    const root = mkdtempSync(join(tmpdir(), 'mcp-config-'))
    try {
      const output = join(root, 'future', 'nested')
      expect(
        unwrapOrThrow(readInstanceConfig({ ...env, IMAGE_OUTPUT_DIR: output })).outputDir
      ).toBe(output)
      writeFileSync(join(root, 'file'), '')
      expect(() =>
        unwrapOrThrow(
          readInstanceConfig({
            ...env,
            IMAGE_OUTPUT_DIR: join(root, 'file', 'nested'),
          })
        )
      ).toThrow('IMAGE_OUTPUT_DIR')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
