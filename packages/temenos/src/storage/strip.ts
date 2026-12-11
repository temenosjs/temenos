/**
 * Removes metadata (EXIF, GPS, XMP, comments, text chunks) from JPEG, PNG and WebP by editing the
 * file's structure: the pixels are never decoded or re-encoded. Other types come back unchanged.
 * A JPEG's EXIF orientation flag goes with it, so a photo that relied on it shows sideways.
 */
export function stripMetadata(bytes: Uint8Array, type: string): Uint8Array {
  try {
    if (type === 'image/jpeg') return stripJpeg(bytes)
    if (type === 'image/png') return stripPng(bytes)
    if (type === 'image/webp') return stripWebp(bytes)
  } catch {
    // a file that does not parse as its type is stored as it came
  }
  return bytes
}

const concat = (parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

function stripJpeg(bytes: Uint8Array): Uint8Array {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return bytes
  const parts: Uint8Array[] = [bytes.subarray(0, 2)]
  let at = 2
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return bytes
    const marker = bytes[at + 1] as number
    if (marker === 0xff) {
      at += 1 // fill byte
      continue
    }
    // SOS: the entropy-coded image follows to the end; keep it all
    if (marker === 0xda) {
      parts.push(bytes.subarray(at))
      return concat(parts)
    }
    const length = ((bytes[at + 2] as number) << 8) | (bytes[at + 3] as number)
    const end = at + 2 + length
    if (length < 2 || end > bytes.length) return bytes
    // APP1 (EXIF, XMP), APP13 (Photoshop), COM: dropped. APP0 (JFIF), APP2 (ICC colour) and the rest: kept
    const drop = marker === 0xe1 || marker === 0xed || marker === 0xfe
    if (!drop) parts.push(bytes.subarray(at, end))
    at = end
  }
  return bytes
}

const PNG_DROP = new Set(['eXIf', 'tEXt', 'iTXt', 'zTXt', 'tIME'])

function stripPng(bytes: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [bytes.subarray(0, 8)]
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let at = 8
  while (at + 12 <= bytes.length) {
    const length = view.getUint32(at)
    const name = String.fromCharCode(...bytes.subarray(at + 4, at + 8))
    const end = at + 12 + length
    if (end > bytes.length) return bytes
    if (!PNG_DROP.has(name)) parts.push(bytes.subarray(at, end))
    at = end
    if (name === 'IEND') break
  }
  return concat(parts)
}

function stripWebp(bytes: Uint8Array): Uint8Array {
  const text = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to))
  if (text(0, 4) !== 'RIFF' || text(8, 12) !== 'WEBP') return bytes
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const kept: Uint8Array[] = []
  let at = 12
  while (at + 8 <= bytes.length) {
    const name = text(at, at + 4)
    const size = view.getUint32(at + 4, true)
    const end = at + 8 + size + (size % 2)
    if (end > bytes.length + 1) return bytes
    if (name !== 'EXIF' && name !== 'XMP ') {
      const chunk = bytes.slice(at, Math.min(end, bytes.length))
      // VP8X flags: bit 3 EXIF, bit 2 XMP
      if (name === 'VP8X') chunk[8] = (chunk[8] as number) & ~0x0c
      kept.push(chunk)
    }
    at = end
  }
  const body = concat(kept)
  const out = new Uint8Array(12 + body.length)
  out.set(bytes.subarray(0, 12))
  out.set(body, 12)
  new DataView(out.buffer).setUint32(4, out.length - 8, true)
  return out
}
