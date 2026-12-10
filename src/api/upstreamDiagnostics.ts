import type { InstanceConfig } from '../types/image.js'

export interface UpstreamRequestContext {
  readonly config: Pick<InstanceConfig, 'apiKey'>
  readonly prompt: string
}

export interface UpstreamDiagnostics {
  readonly upstreamCode?: string
  readonly upstreamType?: string
  readonly upstreamMessage?: string
  readonly networkCode?: string
}

const REDACTED = '[REDACTED]'
const HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  nbsp: ' ',
  quot: '"',
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined
}

export function truncateDiagnostic(value: string, limit: number): string {
  if (value.length <= limit) {
    return value
  }
  const characters = Array.from(value)
  return characters.length <= limit ? value : `${characters.slice(0, limit - 3).join('')}...`
}

function htmlText(value: string): string {
  return value
    .replace(/<!--[\s\S]*?(?:-->|$)/gu, ' ')
    .replace(/<(script|style|pre|textarea)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/giu, ' ')
    .replace(/<[^>]*(?:>|$)/gu, ' ')
    .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/giu, (entity, name: string) => {
      if (!name.startsWith('#')) {
        const key = name.toLowerCase()
        return Object.hasOwn(HTML_ENTITIES, key) ? (HTML_ENTITIES[key] ?? entity) : entity
      }
      const hex = name[1]?.toLowerCase() === 'x'
      const point = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10)
      return point <= 0x10ffff ? String.fromCodePoint(point) : entity
    })
}

function redactLiteral(value: string, literal: string | undefined): string {
  if (!literal) {
    return value
  }
  const escaped = JSON.stringify(literal).slice(1, -1)
  return value.replaceAll(literal, REDACTED).replaceAll(escaped, REDACTED)
}

function singleLine(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim()
}

function redactPrompt(value: string, prompt: string | undefined): string {
  // A single-word prompt can appear as a substring of an unrelated error identifier.
  if (prompt && /^[\p{L}\p{N}]{1,24}$/u.test(prompt)) {
    const word = new RegExp(`(?<![\\p{L}\\p{N}_])${prompt}(?![\\p{L}\\p{N}_])`, 'gu')
    return value.replace(word, REDACTED)
  }
  return redactLiteral(value, prompt)
}

function redactRequestText(value: string, context?: UpstreamRequestContext): string {
  return redactPrompt(
    redactLiteral(value, context?.config.apiKey ?? process.env['IMAGE_API_KEY']),
    context?.prompt
  )
}

export function redactUpstreamText(value: string, context?: UpstreamRequestContext): string {
  const text = singleLine(htmlText(redactRequestText(value, context)))
  const prompt = singleLine(htmlText(context?.prompt ?? ''))
  const safe = redactPrompt(redactRequestText(text, context), prompt)
  // A proxy may echo only the start of a long prompt or the body limit may cut it short.
  const echo = prompt.length > 24 ? safe.indexOf(prompt.slice(0, 24)) : -1
  const prefix = echo < 0 ? safe : `${safe.slice(0, echo)}${REDACTED}`
  return prefix
    .replace(/\bhttps?:\/\/[^\s<>"']+/giu, '[URL_REDACTED]')
    .replace(
      /\bbearer\s+(?:"[^"]*"|'[^']*'|[^\s<>"',;]+)|\bsk-[\w-]+|\bAIza[\w-]{20,}/giu,
      REDACTED
    )
    .replace(
      /\b(?:authorization|(?:image[-_])?api[-_]?key|x-goog-api-key|password|secret|token)["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s<>"',;]+)/giu,
      REDACTED
    )
    .replace(/\bdata:[^\s<>"']+|[\w+/=-]{48,}/gu, REDACTED)
    .replace(
      /(?:\{\s*"|(?:^|\s)\[\s*\{|\b(?:prompt|input(?:[-_]?image)?|image|(?:raw|request|response)[-_ ]?body|content-disposition)["']?\s*[:=])[\s\S]*$/iu,
      REDACTED
    )
    .trim()
}

function diagnosticIdentifier(
  value: unknown,
  context?: UpstreamRequestContext
): string | undefined {
  const identifier =
    typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  if (typeof identifier !== 'string' || !/^[\w.-]{1,80}$/u.test(identifier)) {
    return undefined
  }
  const safe = redactUpstreamText(identifier, context)
  return safe === identifier ? identifier : undefined
}

export function summarizeUpstreamError(
  value: unknown,
  context?: UpstreamRequestContext
): UpstreamDiagnostics {
  const error = asRecord(value)
  const upstreamCode = diagnosticIdentifier(error?.['code'], context)
  const upstreamType =
    diagnosticIdentifier(error?.['type'], context) ??
    diagnosticIdentifier(error?.['status'], context)
  const message = error?.['message']
  const safe = typeof message === 'string' ? redactUpstreamText(message, context) : ''
  return {
    ...(upstreamCode && { upstreamCode }),
    ...(upstreamType && { upstreamType }),
    ...(safe && { upstreamMessage: truncateDiagnostic(safe, 1024) }),
  }
}

export function summarizeErrorBody(
  text: string,
  context?: UpstreamRequestContext
): UpstreamDiagnostics {
  try {
    return summarizeUpstreamError(asRecord(JSON.parse(text))?.['error'], context)
  } catch {
    if (/^\s*[{[]/u.test(text)) {
      return {}
    }
    const safe = redactUpstreamText(text, context)
    return safe ? { upstreamMessage: truncateDiagnostic(safe, 200) } : {}
  }
}
