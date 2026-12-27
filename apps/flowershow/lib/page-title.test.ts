import { describe, expect, it } from 'vitest';
import { displayTitle } from './page-title';

describe('displayTitle', () => {
  it.each(['README', 'readme', 'index', 'Index'])(
    'shows the site name for a home page titled only by its file name (%s)',
    (title) => {
      expect(displayTitle({ title }, '/', 'Garden')).toBe('Garden');
    },
  );

  it('keeps the file name when the site name is empty', () => {
    expect(displayTitle({ title: 'README' }, '/', '')).toBe('README');
  });

  it('keeps every other title', () => {
    for (const title of ['Notes', 'Home', 'README first'])
      expect(displayTitle({ title }, '/', 'Garden')).toBe(title);
    expect(displayTitle({ title: 'README' }, '/guide', 'Garden')).toBe(
      'README',
    );
    expect(displayTitle({ title: 1984 }, '/', 'Garden')).toBe('1984');
  });

  it('is undefined without a usable title', () => {
    expect(displayTitle(null, '/', 'Garden')).toBeUndefined();
    expect(
      displayTitle({ title: { '{ title }': null } }, '/', 'Garden'),
    ).toBeUndefined();
  });
});
