import { env } from '@/env.mjs';
import { resend } from '@/lib/email';

/**
 * Add a user to the newsletter segment in Resend. Newsletters themselves are
 * written and sent as Resend broadcasts from the dashboard.
 *
 * Best effort: failures are logged and never thrown, so sign-up does not
 * depend on it. Skipped while RESEND_NEWSLETTER_SEGMENT_ID is unset.
 */
export async function addNewsletterContact({
  email,
  name,
}: {
  email: string;
  name?: string | null;
}): Promise<void> {
  const segmentId = env.RESEND_NEWSLETTER_SEGMENT_ID;
  if (!segmentId) return;
  const [firstName, ...rest] = name?.trim().split(/\s+/) ?? [];
  try {
    const created = await resend.contacts.create({
      email,
      firstName: firstName || undefined,
      lastName: rest.join(' ') || undefined,
      segments: [{ id: segmentId }],
    });
    if (!created.error) return;

    // The contact may already exist (e.g. imported from Brevo). Adding it to
    // the segment leaves its unsubscribe status as it is.
    const added = await resend.contacts.segments.add({ email, segmentId });
    if (added.error) {
      console.error(
        'Issue adding contact to Resend newsletter segment:',
        created.error,
        added.error,
      );
    }
  } catch (error) {
    console.error('Issue adding contact to Resend newsletter segment:', error);
  }
}
