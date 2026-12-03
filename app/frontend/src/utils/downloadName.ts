/** The file name a download response names in its Content-Disposition header (NS-23). The UTF-8 name in `filename*=UTF-8''…`
 *  (RFC 5987) wins: it carries a Cyrillic title in full, while the plain `filename="…"` next to it is only an ASCII stand-in (the
 *  video id for a non-Latin title). A `filename*` that cannot be decoded is ignored, then the plain name is used, then `fallback`. */
export function fileNameFrom(disposition: string | null | undefined, fallback: string): string {
  const header = disposition ?? ''
  const star = header.match(/(?:^|;)\s*filename\*\s*=\s*([^;]*)/i)
  if (star) {
    const value = unquote(star[1].trim())
    const parts = value.match(/^([^']*)'[^']*'(.*)$/)                      // charset'language'percent-encoded
    if (parts && (parts[1] === '' || /^utf-8$/i.test(parts[1]))) {
      try {
        const name = decodeURIComponent(unquote(parts[2]))
        if (name.trim()) return name
      } catch {
        // malformed percent-encoding: fall through to the plain name
      }
    }
  }
  const plain = header.match(/(?:^|;)\s*filename\s*=\s*("(?:[^"\\]|\\.)*"|[^;]*)/i)
  if (plain) {
    const name = unquote(plain[1].trim()).replace(/\\(.)/g, '$1')        // a quoted string may escape a character with "\"
    if (name.trim()) return name
  }
  return fallback
}

function unquote(text: string): string {
  return text.length >= 2 && text.startsWith('"') && text.endsWith('"') ? text.slice(1, -1) : text
}
