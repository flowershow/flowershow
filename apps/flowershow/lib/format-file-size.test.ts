import { describe, expect, it } from 'vitest';
import { formatFileSize } from './format-file-size';

describe('formatFileSize', () => {
  it('shows bytes under 1 KB', () => {
    expect(formatFileSize(0)).toBe('0 B');
    expect(formatFileSize(1023)).toBe('1023 B');
  });

  it('shows KB and MB with one decimal', () => {
    expect(formatFileSize(1024)).toBe('1.0 KB');
    expect(formatFileSize(18_842)).toBe('18.4 KB');
    expect(formatFileSize(2.3 * 1024 * 1024)).toBe('2.3 MB');
  });

  it('does not round up to 1024.0 KB', () => {
    expect(formatFileSize(1024 * 1024 - 1)).toBe('1.0 MB');
  });
});
