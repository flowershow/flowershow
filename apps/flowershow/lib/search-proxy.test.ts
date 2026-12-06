import { describe, expect, it } from 'vitest';
import { buildMultiSearch } from './search-proxy';

describe('buildMultiSearch', () => {
  it('builds a Typesense request from the allowlist only', () => {
    const out = buildMultiSearch('site1', {
      searches: [
        {
          collection: 'other',
          q: 'hello',
          page: 2,
          per_page: 5,
          filter_by: '$other(id:*)',
          include_fields: '$other(*)',
          preset: 'x',
          query_by: 'secret',
        },
      ],
    });
    expect(out).toEqual({
      searches: [
        {
          collection: 'site1',
          q: 'hello',
          query_by: 'title,description,content',
          page: 2,
          per_page: 5,
          highlight_full_fields: 'title,description,content',
          snippet_threshold: 30,
        },
      ],
    });
  });

  it('keeps only the first search and clamps per_page and page', () => {
    const out = buildMultiSearch('s', {
      searches: [{ q: 'a', per_page: 999, page: 0 }, { q: 'b' }],
    });
    expect(out?.searches).toHaveLength(1);
    expect(out?.searches[0]).toMatchObject({ per_page: 20, page: 1 });
  });

  it('defaults page and per_page, floors non-integers', () => {
    expect(
      buildMultiSearch('s', { searches: [{ q: 'a' }] })?.searches[0],
    ).toMatchObject({ page: 1, per_page: 10 });
    expect(
      buildMultiSearch('s', {
        searches: [{ q: 'a', page: 2.7, per_page: 'x' }],
      })?.searches[0],
    ).toMatchObject({ page: 2, per_page: 10 });
    expect(
      buildMultiSearch('s', { searches: [{ q: 'a', page: 5000 }] })
        ?.searches[0]!.page,
    ).toBe(100);
  });

  it('rejects a body without a string q', () => {
    expect(buildMultiSearch('s', { searches: [{ q: 1 }] })).toBeNull();
    expect(buildMultiSearch('s', null)).toBeNull();
    expect(buildMultiSearch('s', { searches: [] })).toBeNull();
    expect(buildMultiSearch('s', { searches: 'x' })).toBeNull();
    expect(buildMultiSearch('s', { searches: [null] })).toBeNull();
  });

  it('caps q at 256 characters without trimming', () => {
    const out = buildMultiSearch('s', { searches: [{ q: 'x'.repeat(300) }] });
    expect(out?.searches[0]!.q).toHaveLength(256);
    expect(
      buildMultiSearch('s', { searches: [{ q: ' a ' }] })?.searches[0]!.q,
    ).toBe(' a ');
  });
});
