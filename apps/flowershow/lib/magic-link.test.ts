// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { sendEmail, verificationToken, posthog } = vi.hoisted(() => ({
  sendEmail: vi.fn(),
  verificationToken: { findFirst: vi.fn(), deleteMany: vi.fn() },
  posthog: {
    capture: vi.fn(),
    captureException: vi.fn(),
    shutdown: vi.fn(),
  },
}));
vi.mock('@/lib/email', () => ({ sendEmail }));
vi.mock('@/server/db', () => ({ default: { verificationToken } }));
vi.mock('@/lib/server-posthog', () => ({ default: () => posthog }));
vi.mock('@/emails/magic-link', () => ({ MagicLinkEmail: () => null }));

import { addressShape, sendMagicLink } from './magic-link';

const expires = new Date('2030-01-02T00:00:00Z');
const send = () =>
  sendMagicLink({
    identifier: 'ada.l9@example.com',
    url: 'https://cloud.example.com/verify?token=abc',
    expires,
  });
const resendError = (statusCode: number, name: string, message: string) => ({
  data: null,
  error: { statusCode, name, message },
});

beforeEach(() => {
  vi.resetAllMocks();
  verificationToken.findFirst.mockResolvedValue(null);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('sendMagicLink', () => {
  it('sends once when Resend accepts the email', async () => {
    sendEmail.mockResolvedValue({ data: { id: 'e1' }, error: null });
    await expect(send()).resolves.toBeUndefined();
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(verificationToken.deleteMany).not.toHaveBeenCalled();
  });

  it('sends nothing during the cooldown', async () => {
    verificationToken.findFirst.mockResolvedValue({ token: 'recent' });
    await expect(send()).resolves.toBeUndefined();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it.each([
    'Invalid `to` field. The email address needs to follow the `email@example.com` format.',
    'Invalid To field.',
  ])('gives up at once on a refused address: %s', async (message) => {
    sendEmail.mockResolvedValue(resendError(422, 'validation_error', message));
    await expect(send()).rejects.toThrow();

    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(posthog.captureException).not.toHaveBeenCalled();
    expect(posthog.capture).toHaveBeenCalledTimes(1);
    expect(posthog.capture).toHaveBeenCalledWith({
      distinctId: 'system',
      event: 'magic_link_address_rejected',
      properties: { provider: 'resend', address_shape: 'aaa.a9@aaaaaaa.aaa' },
    });
    // Without this the next try meets the cooldown and falsely succeeds.
    expect(verificationToken.deleteMany).toHaveBeenCalledWith({
      where: { identifier: 'ada.l9@example.com', expires },
    });
  });

  describe('when the address is refused', () => {
    beforeEach(() => {
      sendEmail.mockResolvedValue(
        resendError(422, 'validation_error', 'Invalid `to` field.'),
      );
    });

    it('has deleted the token before it calls PostHog', async () => {
      const steps: string[] = [];
      verificationToken.deleteMany.mockImplementation(async () => {
        await Promise.resolve();
        steps.push('token deleted');
      });
      posthog.capture.mockImplementation(() => {
        steps.push('event captured');
      });

      await expect(send()).rejects.toThrow();
      expect(steps).toEqual(['token deleted', 'event captured']);
    });

    it('fails the same way when PostHog is down', async () => {
      posthog.shutdown.mockRejectedValue(new Error('PostHog is down'));
      await expect(send()).rejects.toThrow(
        'Magic-link address refused by the email provider',
      );
      expect(verificationToken.deleteMany).toHaveBeenCalledTimes(1);
    });
  });

  it.each([
    ['a Resend outage', resendError(500, 'application_error', 'Oops')],
    [
      'a 422 about another field',
      resendError(422, 'validation_error', 'Invalid `from` field.'),
    ],
    [
      'another status that names the field',
      resendError(429, 'rate_limit_exceeded', 'Too many emails for `to`.'),
    ],
  ])('retries and reports %s', async (_name, response) => {
    sendEmail.mockResolvedValue(response);
    await expect(send()).rejects.toThrow();
    expectRetriedAndReported();
  });

  it('retries and reports a network error', async () => {
    sendEmail.mockRejectedValue(new Error('socket hang up'));
    await expect(send()).rejects.toThrow();
    expectRetriedAndReported();
  });

  function expectRetriedAndReported() {
    expect(sendEmail).toHaveBeenCalledTimes(2);
    expect(posthog.captureException).toHaveBeenCalledTimes(1);
    expect(posthog.capture).not.toHaveBeenCalled();
    // The email may have gone out, so its link must keep working.
    expect(verificationToken.deleteMany).not.toHaveBeenCalled();
  }
});

it.each([
  ['John.Doe+x9@Example.com', 'aaaa.aaa+a9@aaaaaaa.aaa'],
  ['josé@example.com', 'aaau@aaaaaaa.aaa'],
  ['jo\u200Be@example.com', 'aa?a@aaaaaaa.aaa'],
  ['jo\u0000e@example.com', 'aa?a@aaaaaaa.aaa'],
  ['jo\u3164e@example.com', 'aa?a@aaaaaaa.aaa'], // invisible, yet a letter
  ['\u{1F468}\u200D\u{1F469}@example.com', 'u?u@aaaaaaa.aaa'],
])('masks %j as %s', (email, shape) => {
  expect(addressShape(email)).toBe(shape);
});
