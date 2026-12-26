/**
 * SHA-256 of a file's bytes, as hex. `crypto.subtle` needs HTTPS, so plain-HTTP
 * development falls back to a simple FNV hash (never used in production).
 */
export async function sha256Hex(file: Blob): Promise<string> {
  const buffer = await file.arrayBuffer();
  if (typeof crypto.subtle?.digest === 'function') {
    const hash = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(hash))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  const bytes = new Uint8Array(buffer);
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i]!;
    hash = (hash * 0x01000193) >>> 0;
  }
  return (
    hash.toString(16).padStart(8, '0') +
    file.size.toString(16).padStart(16, '0')
  );
}
