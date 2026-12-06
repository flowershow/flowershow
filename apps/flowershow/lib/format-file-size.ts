const UNITS = ['KB', 'MB', 'GB'];

/** A file size for people: `512 B`, `18.4 KB`, `2.3 MB` (1 KB = 1024 bytes). */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  let value = bytes / 1024;
  let unit = 0;
  // Move up a unit when one decimal would round to 1024 (1024.0 KB → 1.0 MB)
  while (unit < UNITS.length - 1 && Number(value.toFixed(1)) >= 1024) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(1)} ${UNITS[unit]}`;
}
