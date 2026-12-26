import { describe, expect, it } from 'vitest';
import { resolveLastUpdated } from './last-updated';

const on = { showLastUpdated: true };
const changed = new Date('2026-11-30T23:30:00Z');
const resolve = (
  metadata: Record<string, unknown> | null,
  contentUpdatedAt: Date | string | null = changed,
  siteConfig: { showLastUpdated?: boolean } | null = on,
) => resolveLastUpdated({ metadata, siteConfig, contentUpdatedAt });

describe('resolveLastUpdated', () => {
  it('is off unless the site or the page turns it on', () => {
    expect(resolve({ updated: '2026-01-02' }, changed, null)).toBeUndefined();
    expect(resolve({}, changed, {})).toBeUndefined();
    expect(resolve({ showLastUpdated: true }, changed, null)).toEqual({
      iso: '2026-11-30',
    });
    expect(resolve({ showLastUpdated: false })).toBeUndefined();
  });

  it('prefers frontmatter, in key order', () => {
    expect(resolve({ modified: '2026-03-04', updated: '2026-01-02' })).toEqual({
      iso: '2026-01-02',
    });
    for (const key of ['lastUpdated', 'modified', 'lastmod']) {
      expect(resolve({ [key]: '2026-03-04' })).toEqual({ iso: '2026-03-04' });
    }
  });

  it('keeps the written day', () => {
    expect(resolve({ updated: '2026-11-30T00:30:00+02:00' })).toEqual({
      iso: '2026-11-30',
    });
    expect(resolve({ updated: '30 Nov 2026' })).toEqual({ iso: '2026-11-30' });
  });

  it('shows non-dates as written and skips template maps', () => {
    expect(resolve({ updated: 'spring' })).toEqual({ text: 'spring' });
    expect(resolve({ updated: { '{ date }': null } }, null)).toBeUndefined();
  });

  it('otherwise uses the day the content changed, if we saw it', () => {
    expect(resolve(null)).toEqual({ iso: '2026-11-30' });
    expect(resolve({}, '2026-11-30T23:30:00.000Z')).toEqual({
      iso: '2026-11-30',
    });
    expect(resolve({}, null)).toBeUndefined();
  });

  it('hides a computed date that is not after the publish date', () => {
    expect(resolve({ date: '2026-11-30' })).toBeUndefined();
    expect(resolve({ date: '2026-12-24' })).toBeUndefined();
    expect(resolve({ date: '2026-01-01' })).toEqual({ iso: '2026-11-30' });
    // a stated date is always shown
    expect(resolve({ date: '2026-11-30', updated: '2026-11-30' })).toEqual({
      iso: '2026-11-30',
    });
  });
});
