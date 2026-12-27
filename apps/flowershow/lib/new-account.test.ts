// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { post, sendEmail, user } = vi.hoisted(() => ({
  post: vi.fn(),
  sendEmail: vi.fn(),
  user: { update: vi.fn(), updateMany: vi.fn(), findUnique: vi.fn() },
}));
vi.mock('axios', () => ({ default: { post } }));
vi.mock('@/lib/email', () => ({ sendEmail }));
vi.mock('@/server/db', () => ({ default: { user } }));

import { authOptions, readerAuthOptions } from '@/server/auth';
import { startedPublishing } from './new-account';

const created = (createdAt = new Date()) =>
  ({
    user: { id: 'u1', email: 'sam@x.com', name: 'Sam Lee', createdAt },
  }) as any;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('new accounts', () => {
  it('someone who came to publish is welcomed and joins the list', async () => {
    await authOptions.events!.createUser!(created());
    expect(post).toHaveBeenCalledTimes(1);
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'sam@x.com',
        subject: 'Welcome to Flowershow',
      }),
    );
    expect(user.update).not.toHaveBeenCalled();
  });

  it('someone who came to read is only noted', async () => {
    await readerAuthOptions.events!.createUser!(created());
    expect(user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { signedUpToRead: true },
    });
    expect(post).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('an existing account that links a provider is never marked as a reader', async () => {
    await readerAuthOptions.events!.createUser!(created(new Date(0)));
    expect(user.update).not.toHaveBeenCalled();
  });

  it('a failed note does not stop the sign-in', async () => {
    user.update.mockRejectedValueOnce(new Error('db down'));
    await expect(
      readerAuthOptions.events!.createUser!(created()),
    ).resolves.toBeUndefined();
  });
});

describe('startedPublishing', () => {
  it('adds a reader to the list with their first site, without a welcome', async () => {
    user.updateMany.mockResolvedValue({ count: 1 });
    user.findUnique.mockResolvedValue({ email: 'sam@x.com', name: 'Sam Lee' });
    await startedPublishing('u1');
    expect(user.updateMany).toHaveBeenCalledWith({
      where: { id: 'u1', signedUpToRead: true },
      data: { signedUpToRead: false },
    });
    expect(post).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ email: 'sam@x.com' }),
      expect.objectContaining({ timeout: 5000 }),
    );
    expect(sendEmail).not.toHaveBeenCalled();
    expect(user.update).not.toHaveBeenCalled();
  });

  it('tries again with the next site when the list could not be reached', async () => {
    user.updateMany.mockResolvedValue({ count: 1 });
    user.findUnique.mockResolvedValue({ email: 'sam@x.com', name: null });
    post.mockRejectedValueOnce(new Error('timeout'));
    await startedPublishing('u1');
    expect(user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { signedUpToRead: true },
    });
  });

  it('does nothing for everyone else', async () => {
    user.updateMany.mockResolvedValue({ count: 0 });
    await startedPublishing('u1');
    expect(post).not.toHaveBeenCalled();
  });

  it('never fails the site’s creation', async () => {
    user.updateMany.mockRejectedValue(new Error('db down'));
    await expect(startedPublishing('u1')).resolves.toBeUndefined();
  });
});
