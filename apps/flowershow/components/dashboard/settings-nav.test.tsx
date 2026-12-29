import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SettingsNav from './settings-nav';

const scrolled = vi.fn();
Element.prototype.scrollIntoView = function () {
  scrolled(this.id);
};

afterEach(() => {
  cleanup();
  scrolled.mockReset();
  window.location.hash = '';
});

const page = (
  <>
    <SettingsNav isOwner />
    <section id="billing" />
  </>
);

describe('SettingsNav', () => {
  it('jumps to the section named in the address on arrival', () => {
    window.location.hash = '#billing';
    render(page);
    expect(scrolled).toHaveBeenCalledExactlyOnceWith('billing');
  });

  it.each(['', '#nowhere'])('stays put for %j', (hash) => {
    window.location.hash = hash;
    render(page);
    expect(scrolled).not.toHaveBeenCalled();
  });
});
