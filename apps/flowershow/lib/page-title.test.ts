import { describe, expect, it } from 'vitest';
import { displayTitle } from './page-title';

describe('displayTitle', () => {
  it.each(['README', 'readme', 'index'])(
    'gives a home page titled only by its file name (%s) no title',
    (title) => {
      expect(displayTitle({ title }, '/')).toBeUndefined();
    },
  );

  it('keeps every other title', () => {
    expect(displayTitle({ title: 'Garden' }, '/')).toBe('Garden');
    expect(displayTitle({ title: 'Home' }, '/')).toBe('Home');
    expect(displayTitle({ title: 'README first' }, '/')).toBe('README first');
    expect(displayTitle({ title: 'README' }, '/guide')).toBe('README');
    expect(displayTitle({ title: 1984 }, '/')).toBe('1984');
  });

  it('is undefined without a usable title', () => {
    expect(displayTitle(null, '/')).toBeUndefined();
    expect(displayTitle({ title: { '{ title }': null } }, '/x')).toBe(
      undefined,
    );
  });
});
