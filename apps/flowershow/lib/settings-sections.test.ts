import { describe, expect, it } from 'vitest';
import {
  lapsedReadersMessage,
  ownerSectionVisibility,
} from './settings-sections';

describe('ownerSectionVisibility', () => {
  it('shows Billing and Danger Zone to owners regardless of subscription', () => {
    expect(ownerSectionVisibility('owner')).toEqual({
      billing: true,
      danger: true,
    });
  });
  it('shows neither to editors', () => {
    expect(ownerSectionVisibility('editor')).toEqual({
      billing: false,
      danger: false,
    });
  });
});

describe('lapsedReadersMessage', () => {
  const BANNER =
    'Premium has lapsed, so only you can read this site until you renew.';

  it('lapsedReadersMessage: owner of an unpaid MEMBERS site gets the banner; paid, PASSWORD and admins get null', () => {
    const lapsed = { privacyMode: 'MEMBERS', plan: 'FREE' as const };
    expect(lapsedReadersMessage(lapsed, 'owner')).toBe(BANNER);
    expect(lapsedReadersMessage({ ...lapsed, plan: null }, 'owner')).toBe(
      BANNER,
    );
    expect(
      lapsedReadersMessage({ ...lapsed, plan: 'PREMIUM' }, 'owner'),
    ).toBeNull();
    expect(
      lapsedReadersMessage({ privacyMode: 'PASSWORD', plan: 'FREE' }, 'owner'),
    ).toBeNull();
    expect(
      lapsedReadersMessage({ privacyMode: 'PUBLIC', plan: 'FREE' }, 'owner'),
    ).toBeNull();
    expect(lapsedReadersMessage(lapsed, 'admin')).toBeNull();
    expect(lapsedReadersMessage(lapsed, 'lapsed')).toBeNull();
  });
});
