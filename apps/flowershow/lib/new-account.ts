import axios from 'axios';
import { WelcomeEmail } from '@/emails/welcome';
import { env } from '@/env.mjs';
import { sendEmail } from '@/lib/email';
import prisma from '@/server/db';

type Contact = { email: string; name?: string | null };

/** Never throws. False when the person may not be on the list. */
async function addToContactList({ email, name }: Contact): Promise<boolean> {
  try {
    await axios.post(
      'https://api.brevo.com/v3/contacts',
      {
        email,
        listIds: [parseInt(env.BREVO_CONTACT_LISTID)],
        updateEnabled: true,
        attributes: { NAME: name },
      },
      {
        headers: {
          'api-key': `${env.BREVO_API_KEY}`,
          'Content-Type': 'application/json',
        },
        // Sign-in and site creation wait for this.
        timeout: 5000,
      },
    );
    return true;
  } catch (error: any) {
    // Ignore duplicate contact error
    if (error.response?.data?.code === 'duplicate_parameter') return true;
    console.error('Issue adding contact to Brevo:', error.message);
    return false;
  }
}

/** A new account of someone who came to publish: contact list and welcome email. */
export async function welcomePublisher(user: Contact) {
  await addToContactList(user);
  await sendEmail({
    to: user.email,
    subject: 'Welcome to Flowershow',
    react: WelcomeEmail({ userName: user.name?.split(' ')[0] || 'there' }),
  });
}

/**
 * A new account of someone who came to read or join another person's site:
 * neither of those, only a note so `startedPublishing` can catch up later.
 */
export async function markSignedUpToRead(userId: string) {
  try {
    await prisma.user.update({
      where: { id: userId },
      data: { signedUpToRead: true },
    });
  } catch (error) {
    // Never block the sign-in.
    console.error('Could not mark reader account:', error);
  }
}

/**
 * Call when a user gets a site of their own. Someone who signed up to read
 * joins the contact list now, once; for everyone else this does nothing. No
 * welcome email: it says how to make a first site, and they have one. Never
 * throws, so it cannot fail the site's creation.
 */
export async function startedPublishing(userId: string) {
  try {
    const { count } = await prisma.user.updateMany({
      where: { id: userId, signedUpToRead: true },
      data: { signedUpToRead: false },
    });
    if (count === 0) return;
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, name: true },
    });
    if (!user?.email) return;
    const added = await addToContactList({
      email: user.email,
      name: user.name,
    });
    // Try again with their next site.
    if (!added) await markSignedUpToRead(userId);
  } catch (error) {
    console.error('Could not add new publisher to the contact list:', error);
  }
}
