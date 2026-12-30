import { MagicLinkEmail } from '@/emails/magic-link';
import { sendEmail } from '@/lib/email';
import PostHogClient from '@/lib/server-posthog';
import prisma from '@/server/db';

// Per-email cooldown between magic-link emails, to prevent inbox spamming and
// protect sender deliverability.
const MAGIC_LINK_COOLDOWN_MS = 60 * 1000;

/**
 * An email address with its letters, digits and symbols masked: enough to see
 * which form of address was refused, without saying whose it is.
 */
export function addressShape(email: string): string {
  return (
    email
      // First, because some invisible characters also count as letters.
      .replace(/[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}]/gu, '?')
      .replace(/\p{L}/gu, (letter) => (/[a-z]/i.test(letter) ? 'a' : 'u'))
      .replace(/\p{Nd}/gu, '9')
      // Emoji and other symbols: a name can be written in them.
      .replace(/[^ -~]/gu, 'u')
  );
}

/** Resend will not send to this address, however often we ask. */
function isAddressRefusal(error: {
  statusCode?: number | null;
  message?: string;
}): boolean {
  return (
    error.statusCode === 422 && /`to`|\bto field\b/i.test(error.message ?? '')
  );
}

/** Sends the sign-in link. Throws when it could not be sent. */
export async function sendMagicLink({
  identifier: email,
  url,
  expires,
}: {
  identifier: string;
  url: string;
  expires: Date;
}): Promise<void> {
  const recentToken = await prisma.verificationToken.findFirst({
    where: {
      identifier: email,
      expires: {
        gt: new Date(expires.getTime() - MAGIC_LINK_COOLDOWN_MS),
        lt: expires,
      },
    },
  });

  if (recentToken) {
    // A link was just sent; silently skip to avoid inbox spam. The user
    // already received (or is about to receive) the first email.
    console.log(`Magic-link cooldown active for ${email}, skipping send`);
    return;
  }

  // Sign-in is blocked on this email actually going out, so unlike our
  // best-effort emails we retry transient failures and, if it still
  // fails, throw — NextAuth then routes to the error page instead of
  // showing a false "check your email". The failure is tracked so the
  // team has a signal too.
  const MAX_ATTEMPTS = 2;
  let lastError: unknown;
  let addressRefused = false;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const result = await sendEmail({
        to: email,
        subject: 'Your Flowershow sign-in link',
        react: MagicLinkEmail({ url }),
      });
      // Resend reports API errors on `error` rather than throwing.
      if (result?.error) {
        if (isAddressRefusal(result.error)) {
          addressRefused = true;
          break;
        }
        throw new Error(`Resend error: ${JSON.stringify(result.error)}`);
      }
      return; // delivered
    } catch (err) {
      lastError = err;
      console.error(
        `Magic-link send attempt ${attempt}/${MAX_ATTEMPTS} failed for ${email}:`,
        err,
      );
    }
  }

  if (addressRefused) {
    // NextAuth saves the token while this function runs. Left in place, it
    // would start the cooldown, and a second try would send nothing and
    // still say "check your inbox". Deleted before the event is sent, because
    // that can take many seconds when PostHog is slow.
    await prisma.verificationToken.deleteMany({
      where: { identifier: email, expires },
    });

    try {
      const posthog = PostHogClient();
      posthog.capture({
        distinctId: 'system',
        event: 'magic_link_address_rejected',
        properties: { provider: 'resend', address_shape: addressShape(email) },
      });
      await posthog.shutdown();
    } catch (err) {
      console.error('Failed to record a refused magic-link address:', err);
    }

    throw new Error('Magic-link address refused by the email provider');
  }

  const posthog = PostHogClient();
  posthog.captureException(lastError, 'system', {
    context: 'magic_link_send',
    provider: 'resend',
  });
  await posthog.shutdown();

  throw new Error('Failed to send magic-link email');
}
