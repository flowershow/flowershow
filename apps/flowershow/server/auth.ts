import { PrismaAdapter } from '@next-auth/prisma-adapter';
import axios from 'axios';
import { getServerSession, type NextAuthOptions } from 'next-auth';
import type { Adapter } from 'next-auth/adapters';
import EmailProvider from 'next-auth/providers/email';
import GitHubProvider, { type GithubProfile } from 'next-auth/providers/github';
import GoogleProvider from 'next-auth/providers/google';
import { MagicLinkEmail } from '@/emails/magic-link';
import { WelcomeEmail } from '@/emails/welcome';
import { env } from '@/env.mjs';
import {
  canAutoLinkByEmail,
  type GithubEmail,
  isFreshlyCreatedUser,
  isProviderEmailVerified,
  originalSignInMethod,
  pickGithubEmail,
} from '@/lib/account-linking';
import { resolveAuthRedirect } from '@/lib/auth-redirect';
import { isDisposableEmail } from '@/lib/disposable-email';
import { sendEmail } from '@/lib/email';
import { generateUsername } from '@/lib/generate-username';
import { normalizeEmail } from '@/lib/normalize-email';
import {
  REVIEW_LOGIN_PROVIDER_ID,
  reviewLoginProviders,
} from '@/lib/review-login';
import PostHogClient from '@/lib/server-posthog';
import prisma from '@/server/db';

const VERCEL_DEPLOYMENT = !!env.VERCEL_URL;

// Per-email cooldown between magic-link emails, to prevent inbox spamming and
// protect sender deliverability.
const MAGIC_LINK_COOLDOWN_MS = 60 * 1000;

// Wrap the Prisma adapter so that `username` (required, unique, subdomain-safe)
// is always set when creating a user. OAuth sign-ins pass a username through
// their `profile()` callback (GitHub uses the login as-is); magic-link and
// Google sign-ins have it generated from the email address.
const prismaAdapter = PrismaAdapter(prisma);
const adapter: Adapter = {
  ...prismaAdapter,
  createUser: async (data) => {
    const username =
      (data as { username?: string }).username ??
      (await generateUsername(data.email!));
    return prismaAdapter.createUser!({ ...data, username } as typeof data);
  },
};

export const authOptions: NextAuthOptions = {
  providers: [
    GitHubProvider({
      clientId: env.NEXT_PUBLIC_AUTH_GITHUB_ID as string,
      clientSecret: env.AUTH_GITHUB_SECRET as string,
      issuer: 'https://github.com/login/oauth',
      // this will be passed to signIn callback as user
      // important: the object returned will be used by prisma adapter to create the user
      // so it should include required data
      profile(profile: GithubProfile) {
        return {
          id: profile.id.toString(),
          name: profile.name || profile.login,
          ghUsername: profile.login,
          username: profile.login,
          email: profile.email,
          image: profile.avatar_url,
        };
      },
      authorization: {
        params: {
          // Removed 'repo' scope - GitHub App will handle repository access
          scope: 'read:user user:email',
        },
      },
      // Replaces NextAuth's default, which falls back to an UNVERIFIED address
      // from /user/emails. We use only GitHub-verified addresses and flag them
      // with `email_verified`, which gates account linking (see signIn below).
      userinfo: {
        url: 'https://api.github.com/user',
        async request({ client, tokens }) {
          const profile = await client.userinfo(tokens.access_token!);
          let emails: GithubEmail[] | null = null;
          try {
            const res = await fetch('https://api.github.com/user/emails', {
              headers: { Authorization: `token ${tokens.access_token}` },
            });
            if (res.ok) emails = await res.json();
          } catch (err) {
            console.error('GitHub /user/emails fetch failed:', err);
          }
          const { email, verified } = pickGithubEmail(
            emails,
            profile.email as string | null | undefined,
          );
          return { ...profile, email, email_verified: verified } as any;
        },
      },
      // Safe only because signIn below rejects the link unless both the
      // incoming email and the existing user's email are verified.
      allowDangerousEmailAccountLinking: true,
    }),
    GoogleProvider({
      clientId: env.AUTH_GOOGLE_ID as string,
      clientSecret: env.AUTH_GOOGLE_SECRET as string,
      // See GitHub above: gated on `email_verified` in the signIn callback.
      allowDangerousEmailAccountLinking: true,
      async profile(profile) {
        return {
          id: profile.sub,
          name: profile.name,
          email: profile.email,
          image: profile.picture,
          // Generated (sanitised + collision-checked) from the email rather
          // than using the raw email prefix.
          username: await generateUsername(profile.email),
        };
      },
    }),
    EmailProvider({
      from: 'Flowershow <support@flowershow.app>',
      normalizeIdentifier: normalizeEmail,
      sendVerificationRequest: async ({ identifier: email, url, expires }) => {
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
        for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
          try {
            const result = await sendEmail({
              to: email,
              subject: 'Your Flowershow sign-in link',
              react: MagicLinkEmail({ url }),
            });
            // Resend reports API errors on `error` rather than throwing.
            if (result?.error) {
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

        const posthog = PostHogClient();
        posthog.captureException(lastError, 'system', {
          context: 'magic_link_send',
          provider: 'resend',
        });
        await posthog.shutdown();

        throw new Error('Failed to send magic-link email');
      },
    }),
    ...reviewLoginProviders(),
  ],
  pages: {
    signIn: `/login`,
    verifyRequest: `/login`,
    error: '/login', // Error code passed in query string as ?error=
  },
  adapter,
  session: {
    strategy: 'jwt',
    maxAge: 30 * 24 * 60 * 60, // 30 days
  },
  cookies: {
    sessionToken: {
      name: `${VERCEL_DEPLOYMENT ? '__Secure-' : ''}next-auth.session-token`,
      options: {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        // In production: .flowershow.app allows cookies across all subdomains
        // In development: .flowershow.local requires adding entries to /etc/hosts:
        //   127.0.0.1 flowershow.local cloud.flowershow.local my.flowershow.local
        domain: VERCEL_DEPLOYMENT ? '.flowershow.app' : '.flowershow.local',
        secure: VERCEL_DEPLOYMENT,
      },
    },
  },
  events: {
    createUser: async ({ user }) => {
      // console.log("createUser", { user: message.user });
      // Called AFTER user is created in the DB
      // user: prisma user
      // NextAuth also fires this when it links a new provider to an existing
      // user by email; don't re-welcome them.
      if (!isFreshlyCreatedUser(user as { createdAt?: Date })) return;
      if (!user.email) return;
      // Add user to Brevo contact list
      try {
        await axios.post(
          'https://api.brevo.com/v3/contacts',
          {
            email: user.email,
            listIds: [parseInt(env.BREVO_CONTACT_LISTID)],
            updateEnabled: true,
            attributes: { NAME: user.name },
          },
          {
            headers: {
              'api-key': `${env.BREVO_API_KEY}`,
              'Content-Type': 'application/json',
            },
          },
        );
      } catch (error: any) {
        // Ignore duplicate contact error
        if (error.response?.data?.code !== 'duplicate_parameter') {
          console.error('Issue adding contact to Brevo:', error.message);
        }
      }

      // Send welcome email
      const userName = user.name?.split(' ')[0] || 'there';
      await sendEmail({
        to: user.email!,
        subject: 'Welcome to Flowershow',
        react: WelcomeEmail({ userName }),
      });
    },
    signIn: async ({ user, account, profile, isNewUser }) => {
      // Capture sign_up here rather than in `createUser`: for OAuth,
      // `events.createUser` fires before `linkAccount`, so no Account row
      // exists yet to read the provider from; for magic-link there is never an
      // Account row at all. This event runs after linking and receives the
      // `account` directly, so `account.provider` is reliable for every flow
      // ('github' | 'google' | 'email').
      if (!isNewUser) return;
      // NextAuth reports a by-email account link as a new user too.
      if (!isFreshlyCreatedUser(user as { createdAt?: Date })) return;

      // Record that the provider verified this new user's email, so a later
      // sign-in with another provider can be linked to it safely.
      if (
        account &&
        account.provider !== 'email' &&
        user.email &&
        isProviderEmailVerified(account.provider, profile)
      ) {
        await prisma.user.update({
          where: { id: user.id },
          data: { emailVerified: new Date() },
        });
      }

      const posthog = PostHogClient();
      posthog.capture({
        distinctId: user.id,
        event: 'sign_up',
        properties: {
          auth_provider: account?.provider ?? 'unknown',
        },
      });
      await posthog.shutdown();
    },
  },
  callbacks: {
    redirect: async ({ url, baseUrl }) =>
      // The claim flow logs in on the cloud domain and returns to the apex.
      resolveAuthRedirect({
        url,
        baseUrl,
        allowedHosts: [
          env.NEXT_PUBLIC_HOME_DOMAIN,
          env.NEXT_PUBLIC_CLOUD_DOMAIN,
          env.NEXT_PUBLIC_ROOT_DOMAIN,
        ],
      }),
    signIn: async ({ user, account, profile, email }) => {
      // console.log("signIn", { user, account, profile });
      // This is called only once
      // user:
      //   on first sign up - value returned from profile method above
      //   on subsequent sign in - prisma user
      // account: OAuth response with fresh tokens from provider
      // profile: full GitHub or Google profile
      // email: set only when a magic link is requested, before it is sent

      // No throwaway addresses for new accounts. NextAuth passes a placeholder
      // user whose id is the email when no account has it yet, so people who
      // already signed up with such an address can still get in.
      if (
        email?.verificationRequest &&
        user.email &&
        user.id === user.email &&
        (await isDisposableEmail(user.email))
      ) {
        console.warn(
          `Sign-up refused, disposable email domain: ${user.email.split('@')[1]}`,
        );
        // Absolute: next-auth's client parses it with `new URL()`.
        return `${VERCEL_DEPLOYMENT ? 'https' : 'http'}://${env.NEXT_PUBLIC_CLOUD_DOMAIN}/login?error=DisposableEmail`;
      }

      // Magic-link sign-ins have no OAuth profile — the token was already
      // verified by NextAuth before this callback runs, so allow them through
      // before the OAuth-only account/token logic below. Same for the review
      // account, whose password `authorize` checked; it has no Account row.
      if (
        account?.provider === 'email' ||
        account?.provider === REVIEW_LOGIN_PROVIDER_ID
      ) {
        return true;
      }

      if (!account || !profile) return false;

      const existingAccount = await prisma.account.findFirst({
        where: {
          provider: account.provider,
          providerAccountId: account.providerAccountId, // same as profile.id
        },
      });

      if (existingAccount) {
        try {
          await prisma.account.update({
            where: {
              provider_providerAccountId: {
                provider: account.provider,
                providerAccountId: account.providerAccountId,
              },
            },
            data: {
              access_token: account.access_token,
              expires_at: account.expires_at,
              id_token: account.id_token,
              refresh_token: account.refresh_token,
              session_state: account.session_state,
              scope: account.scope,
            },
          });

          // Update user data based on provider
          // Note: We never update username on sign-in - it's only set on initial account creation
          // and can only be changed manually by the user
          const updateData: any = {};

          if (account.provider === 'github') {
            updateData.ghUsername = (profile as any).login;
            updateData.name = (profile as any).name || (profile as any).login;
          } else if (account.provider === 'google') {
            updateData.name = (profile as any).name;
          }

          await prisma.user.update({
            where: { id: user.id },
            data: updateData,
          });
        } catch (error) {
          console.error('SignIn error:', error);
          return false;
        }
        return true;
      }

      // First sign-in with this provider. If another user already has this
      // email, NextAuth will link to it (allowDangerousEmailAccountLinking) —
      // permit that only when both emails are verified; otherwise tell the
      // user which method they signed up with.
      if (user.email) {
        const existingUser = await prisma.user.findUnique({
          where: { email: user.email },
          select: {
            emailVerified: true,
            accounts: { select: { provider: true } },
          },
        });
        if (
          existingUser &&
          !canAutoLinkByEmail({
            provider: account.provider,
            profile,
            existingUser,
          })
        ) {
          const method = originalSignInMethod(existingUser);
          return `/login?error=OAuthAccountNotLinked&method=${encodeURIComponent(method)}`;
        }
      }
      return true;
    },
    jwt: async ({ token, user, account, profile, trigger, session }) => {
      // console.log("jwt", { token, user, account, profile, trigger, session });
      // token:
      //   first time it's called (sign in): minimal token with name, email, picture and sub (user ID)
      //   subsequent calls (get session): token with validity properties + any extra ones that we added first time in this callback
      // (available only on first call) account: OAuth response with fresh tokens from provider
      // (available only on first call) user: prisma user
      // (available only on first call) profile: full GitHub profile
      // trigger: "signIn" | "signUp" | "update" - indicates why this callback was called
      // session: data passed to update() function

      if (trigger === 'update' && session?.username) {
        token.username = session.username;
      }

      if (account) {
        token.accessToken = account.access_token!;
      }

      if (user) {
        token.id = user.id;
        token.name = user.name;
        token.username = user.username;
        token.email = user.email;
        token.image = user.image;
        token.role = user.role!;
      }
      return token;
    },
    session: async ({ session, token }) => {
      // console.log("session", { session, token });
      session.user = {
        id: token.id,
        name: token.name,
        username: token.username,
        email: token.email,
        image: token.image,
        role: token.role,
      };
      session.accessToken = token.accessToken!;

      return session;
    },
  },
};

export function getSession() {
  return getServerSession(authOptions);
}
