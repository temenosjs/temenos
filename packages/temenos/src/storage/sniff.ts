/** What the first bytes of a file say it is, for the types that matter in an upload. */

const ascii = (bytes: Uint8Array, at: number, text: string): boolean => {
  for (let i = 0; i < text.length; i++) if (bytes[at + i] !== text.charCodeAt(i)) return false
  return true
}
const starts = (bytes: Uint8Array, ...values: number[]): boolean =>
  values.every((value, i) => bytes[i] === value)

const looksLikeText = (bytes: Uint8Array): boolean => {
  if (bytes.length === 0) return false
  if (bytes.includes(0)) return false
  try {
    // a cut multi-byte character at the end of the sample is not an error
    new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, bytes.length - 3))
    return true
  } catch {
    return false
  }
}

/**
 * The media type the bytes have, or `undefined` when they match no known signature and are not
 * text. Text is `text/plain` (or `image/svg+xml` when it is an SVG, which can carry scripts).
 */
export function sniff(bytes: Uint8Array): string | undefined {
  if (starts(bytes, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png'
  if (starts(bytes, 0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (ascii(bytes, 0, 'GIF87a') || ascii(bytes, 0, 'GIF89a')) return 'image/gif'
  if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP')) return 'image/webp'
  if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WAVE')) return 'audio/wav'
  if (ascii(bytes, 0, '%PDF-')) return 'application/pdf'
  if (starts(bytes, 0x50, 0x4b, 0x03, 0x04) || starts(bytes, 0x50, 0x4b, 0x05, 0x06))
    return 'application/zip'
  if (starts(bytes, 0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)) return 'application/x-cfb'
  if (starts(bytes, 0x1f, 0x8b)) return 'application/gzip'
  if (starts(bytes, 0x1a, 0x45, 0xdf, 0xa3)) return 'video/webm'
  if (ascii(bytes, 0, 'OggS')) return 'audio/ogg'
  if (ascii(bytes, 0, 'ID3') || (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0))
    return 'audio/mpeg'
  if (ascii(bytes, 4, 'ftyp')) {
    const brand = String.fromCharCode(...bytes.subarray(8, 12))
    if (brand === 'avif') return 'image/avif'
    if (['heic', 'heix', 'mif1', 'msf1'].includes(brand)) return 'image/heic'
    if (brand === 'qt  ') return 'video/quicktime'
    if (brand === 'M4A ') return 'audio/mp4'
    return 'video/mp4'
  }
  if (looksLikeText(bytes)) {
    const head = new TextDecoder().decode(bytes.subarray(0, 1024)).trimStart().toLowerCase()
    if (head.includes('<svg')) return 'image/svg+xml'
    return 'text/plain'
  }
  return undefined
}

const ZIP_FAMILY = [
  'application/zip',
  'application/x-zip-compressed',
  'application/epub+zip',
  'application/java-archive',
  'application/vnd.openxmlformats-officedocument.',
  'application/vnd.oasis.opendocument.',
]
const TEXT_LIKE = [
  'application/json',
  'application/xml',
  'application/javascript',
  'application/x-yaml',
  'application/yaml',
  'application/x-ndjson',
]

const normalize = (type: string): string => {
  const base = type.split(';')[0]?.trim().toLowerCase() ?? ''
  return base === 'image/jpg' || base === 'image/pjpeg' ? 'image/jpeg' : base
}

/** Whether a type the client declared can describe bytes that were sniffed as `detected`. */
export function compatible(detected: string, declared: string): boolean {
  const claim = normalize(declared)
  if (claim === detected) return true
  switch (detected) {
    case 'application/zip':
      return ZIP_FAMILY.some((z) => claim === z || (z.endsWith('.') && claim.startsWith(z)))
    case 'application/x-cfb':
      return claim === 'application/msword' || claim.startsWith('application/vnd.ms-')
    case 'text/plain':
      return claim.startsWith('text/') || TEXT_LIKE.includes(claim) || claim.endsWith('+json')
    case 'video/mp4':
      return claim.startsWith('video/') || claim === 'audio/mp4' || claim === 'audio/x-m4a'
    case 'audio/mp4':
      return claim === 'audio/x-m4a' || claim === 'audio/m4a' || claim === 'video/mp4'
    case 'image/heic':
      return claim === 'image/heif'
    case 'video/webm':
      return claim === 'video/x-matroska' || claim === 'audio/webm' || claim === 'audio/x-matroska'
    case 'audio/ogg':
      return claim === 'video/ogg' || claim === 'application/ogg'
    case 'audio/wav':
      return claim === 'audio/x-wav' || claim === 'audio/wave' || claim === 'audio/vnd.wave'
    case 'audio/mpeg':
      return claim === 'audio/mp3'
    case 'application/gzip':
      return claim === 'application/x-gzip'
    default:
      return false
  }
}

/** Whether `type` is allowed by a list that may hold patterns such as `image/*`. */
export function isAllowed(type: string, allow: readonly string[]): boolean {
  const t = normalize(type)
  return allow.some((entry) => {
    const rule = normalize(entry)
    return rule.endsWith('/*') ? t.startsWith(rule.slice(0, -1)) : t === rule
  })
}

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/heic': 'heic',
  'image/svg+xml': 'svg',
  'application/pdf': 'pdf',
  'application/zip': 'zip',
  'application/gzip': 'gz',
  'application/json': 'json',
  'text/plain': 'txt',
  'text/csv': 'csv',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
}

/** A file extension for a media type, or none when it has no well-known one. */
export const extensionFor = (type: string): string | undefined => EXTENSIONS[normalize(type)]

export { normalize as normalizeType }
