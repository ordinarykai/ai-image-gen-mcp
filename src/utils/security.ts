export class SecurityManager {
  sanitizeFilename(filename: string): string {
    let sanitized = filename.replace(/[\0/\\]/g, '')

    sanitized = sanitized
      .split('')
      .filter((char) => {
        const code = char.charCodeAt(0)
        return code > 31 && code !== 127
      })
      .join('')

    sanitized = sanitized.replace(/^\.+|\.+$/g, '').trim()

    if (sanitized.length === 0) {
      sanitized = `secure-file-${Date.now()}`
    }

    return sanitized
  }
}
