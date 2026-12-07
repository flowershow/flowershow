import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (task: unknown) => (typeof task === 'function' ? task() : task),
}));
vi.mock('next/cache', () => ({
  unstable_cache: (fn: () => unknown) => fn,
  revalidateTag: vi.fn(),
}));
vi.mock('@/lib/cli-auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/cli-auth')>()),
  validateAccessToken: vi.fn(),
}));
vi.mock('@/lib/content-store', () => ({ fetchFile: vi.fn() }));
vi.mock('@/lib/site-viewer', () => ({ getSiteViewer: vi.fn() }));
vi.mock('@/lib/server-posthog', () => {
  const client = {
    capture: vi.fn(),
    captureException: vi.fn(),
    shutdown: vi.fn().mockResolvedValue(undefined),
  };
  return { default: () => client, __esModule: true };
});
vi.mock('@/server/db', () => ({
  default: {
    site: { findUnique: vi.fn() },
    blob: { findUnique: vi.fn(), findMany: vi.fn() },
    annotation: { findFirst: vi.fn(), update: vi.fn() },
    user: { findUnique: vi.fn() },
  },
}));

import { validateAccessToken } from '@/lib/cli-auth';
import PostHogClient from '@/lib/server-posthog';
import { getSiteViewer } from '@/lib/site-viewer';
import prisma from '@/server/db';
import { POST } from './route';

const siteFind = prisma.site.findUnique as ReturnType<typeof vi.fn>;
const blobFind = prisma.blob.findUnique as ReturnType<typeof vi.fn>;
const annFindFirst = prisma.annotation.findFirst as ReturnType<typeof vi.fn>;
const annUpdate = prisma.annotation.update as ReturnType<typeof vi.fn>;
const posthog = PostHogClient();
const validateToken = validateAccessToken as ReturnType<typeof vi.fn>;

const SITE = {
  id: 'site-1',
  userId: 'owner-1',
  plan: 'FREE',
  members: [] as { userId: string; role: string }[],
  privacyMode: 'PUBLIC',
  tokenVersion: 0,
  configJson: { annotations: true },
  isTemporary: false,
  anonymousOwnerId: null,
  projectName: 'notes',
  customDomain: null,
  subdomain: 'notes-ada',
  user: { username: 'ada' },
};
const ROW = {
  id: 'ann-1',
  siteId: 'site-1',
  path: 'notes/draft.md',
  exact: 'brown fox',
  prefix: '',
  suffix: '',
  startOffset: 10,
  endOffset: 19,
  blobSha: 'sha-a',
  status: 'open',
  resolvedAt: null,
  resolvedBy: null,
  note: 'Make it red',
  authorName: 'Ada',
  createdAt: new Date('2026-10-03T10:00:00.000Z'),
  replies: [
    {
      id: 'rep-1',
      annotationId: 'ann-1',
      note: 'Done',
      authorName: null,
      byOwner: true,
      createdAt: new Date('2026-11-07T10:00:00.000Z'),
    },
  ],
};

const viewerMock = getSiteViewer as ReturnType<typeof vi.fn>;
const userFind = prisma.user.findUnique as ReturnType<typeof vi.fn>;
const MEMBERS_SITE = { ...SITE, privacyMode: 'MEMBERS', plan: 'PREMIUM' };
const SITE_HOST = { host: 'notes-ada.flowershow.me' };
const SAME_ORIGIN = {
  ...SITE_HOST,
  origin: 'https://notes-ada.flowershow.me',
};

const params = () => ({
  params: Promise.resolve({ siteId: 'site-1', annotationId: 'ann-1' }),
});
const postReq = (
  body: unknown,
  contentType = 'application/json',
  headers: Record<string, string> = {},
) =>
  new NextRequest(
    'http://localhost/api/sites/id/site-1/annotations/ann-1/status',
    {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { 'content-type': contentType, ...headers },
    },
  );
const memberReq = (body: unknown) =>
  postReq(body, 'application/json', SAME_ORIGIN);

beforeEach(() => {
  vi.clearAllMocks();
  viewerMock.mockResolvedValue(null);
  userFind.mockResolvedValue({ name: 'Ada Lovelace', username: 'ada' });
  siteFind.mockResolvedValue(SITE);
  annFindFirst.mockResolvedValue({ id: 'ann-1', path: 'notes/draft.md' });
  blobFind.mockResolvedValue({
    metadata: {},
    sha: 'sha-a',
    appPath: '/notes/draft',
  });
  annUpdate.mockImplementation(async ({ data }) => ({ ...ROW, ...data }));
});

describe('POST status', () => {
  it('resolves with the trimmed name and returns the annotation with replies', async () => {
    const res = await POST(
      postReq({ status: 'resolved', authorName: ' Maya ' }),
      params(),
    );
    expect(res.status).toBe(200);
    const { annotation } = await res.json();
    expect(annotation).toMatchObject({
      id: 'ann-1',
      status: 'resolved',
      resolvedBy: 'Maya',
    });
    expect(annotation.replies).toEqual([
      expect.objectContaining({ id: 'rep-1', byOwner: true, note: 'Done' }),
    ]);
    const data = annUpdate.mock.calls[0]![0].data;
    expect(data).toMatchObject({ status: 'resolved', resolvedBy: 'Maya' });
    expect(data.resolvedAt).toBeInstanceOf(Date);
    expect(posthog.capture).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'annotation_status_changed' }),
    );
  });

  it('resolves with no name as resolvedBy null', async () => {
    await POST(postReq({ status: 'resolved' }), params());
    expect(annUpdate.mock.calls[0]![0].data.resolvedBy).toBeNull();
  });

  it('reopening clears resolvedAt and resolvedBy', async () => {
    await POST(postReq({ status: 'open', authorName: 'Maya' }), params());
    expect(annUpdate.mock.calls[0]![0].data).toEqual({
      status: 'open',
      resolvedAt: null,
      resolvedBy: null,
    });
  });

  it('is a 404 for an annotation not on this site, or a page with annotations off', async () => {
    annFindFirst.mockResolvedValueOnce(null);
    expect((await POST(postReq({ status: 'resolved' }), params())).status).toBe(
      404,
    );
    siteFind.mockResolvedValue({ ...SITE, configJson: {} });
    expect((await POST(postReq({ status: 'resolved' }), params())).status).toBe(
      404,
    );
    expect(annUpdate).not.toHaveBeenCalled();
  });

  it('rejects non-JSON and invalid status', async () => {
    expect(
      (await POST(postReq('status=resolved', 'text/plain'), params())).status,
    ).toBe(415);
    expect((await POST(postReq({ status: 'deleted' }), params())).status).toBe(
      400,
    );
  });

  it('MEMBERS: a viewer cannot resolve (403); a commenter resolves under their account name, whatever authorName says', async () => {
    siteFind.mockResolvedValue(MEMBERS_SITE);
    viewerMock.mockResolvedValue({ userId: 'u-1', role: 'viewer' });
    for (const status of ['resolved', 'open']) {
      const res = await POST(
        memberReq({ status, authorName: 'The Owner' }),
        params(),
      );
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({
        error: 'forbidden',
        message: 'Ask for commenter access',
      });
    }
    viewerMock.mockResolvedValue(null);
    expect(
      (await POST(memberReq({ status: 'resolved' }), params())).status,
    ).toBe(404);
    expect(annUpdate).not.toHaveBeenCalled();

    viewerMock.mockResolvedValue({ userId: 'u-2', role: 'commenter' });
    const res = await POST(
      memberReq({ status: 'resolved', authorName: 'The Owner' }),
      params(),
    );
    expect(res.status).toBe(200);
    expect(annUpdate.mock.calls[0]![0].data.resolvedBy).toBe('Ada Lovelace');
    expect((await res.json()).annotation.resolvedBy).toBe('Ada Lovelace');
  });

  it('MEMBERS: a manager resolves under their account name, whatever authorName says', async () => {
    validateToken.mockResolvedValue({ userId: 'ed-1' });
    siteFind.mockResolvedValue({
      ...MEMBERS_SITE,
      members: [{ userId: 'ed-1', role: 'EDITOR' }],
    });
    userFind.mockResolvedValue({ name: 'Ed Itor', username: 'ed' });
    (prisma.blob.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    const res = await POST(
      postReq({ status: 'resolved', authorName: 'Someone else' }, undefined, {
        authorization: 'Bearer pat',
      }),
      params(),
    );
    expect(res.status).toBe(200);
    expect(userFind).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'ed-1' } }),
    );
    expect(annUpdate.mock.calls[0]![0].data.resolvedBy).toBe('Ed Itor');
  });

  it('PUBLIC and PASSWORD: status keeps today’s rule (any reader, body authorName)', async () => {
    const res = await POST(
      postReq({ status: 'resolved', authorName: 'Maya' }),
      params(),
    );
    expect(res.status).toBe(200);
    expect(annUpdate.mock.calls[0]![0].data.resolvedBy).toBe('Maya');

    // A PASSWORD-site reader (here a member, so no visitor cookie is needed).
    siteFind.mockResolvedValue({ ...SITE, privacyMode: 'PASSWORD' });
    viewerMock.mockResolvedValue({ userId: 'u-1', role: 'viewer' });
    const pw = await POST(
      postReq({ status: 'resolved', authorName: 'Maya' }),
      params(),
    );
    expect(pw.status).toBe(200);
    expect(annUpdate.mock.calls[1]![0].data.resolvedBy).toBe('Maya');
    expect(userFind).not.toHaveBeenCalled();
  });
});
