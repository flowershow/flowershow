import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import {
  githubSyncConflict,
  githubSyncConflictMessage,
} from './github-sync-guard';

const req = (headers: Record<string, string> = {}) =>
  new NextRequest('http://localhost/api/sites/id/s1/files', {
    method: 'POST',
    headers,
  });

const synced = {
  ghRepository: 'alice/notes',
  installationRepositoryId: null,
  installationRepository: null,
};

describe('githubSyncConflict', () => {
  it('allows a site without GitHub', () => {
    expect(
      githubSyncConflict(req(), {
        ghRepository: null,
        installationRepositoryId: null,
        installationRepository: null,
      }),
    ).toBeNull();
  });

  it('refuses a GitHub-synced site with 409 github_sync_conflict', async () => {
    const res = githubSyncConflict(req(), synced);
    expect(res?.status).toBe(409);
    const body = await res?.json();
    expect(body.error).toBe('github_sync_conflict');
    // Old plugins and CLIs show `message`; error_description carries the same text
    expect(body.message).toBe(githubSyncConflictMessage('alice/notes'));
    expect(body.error_description).toBe(body.message);
    expect(body.message).toContain('alice/notes');
    expect(body.repository).toBe('alice/notes');
  });

  it('allows the write when the client opts in', () => {
    expect(
      githubSyncConflict(
        req({ 'X-Flowershow-Allow-GitHub-Sync-Overwrite': 'true' }),
        synced,
      ),
    ).toBeNull();
    // Header names are case-insensitive, and so is the value
    expect(
      githubSyncConflict(
        req({ 'x-flowershow-allow-github-sync-overwrite': 'TRUE' }),
        synced,
      ),
    ).toBeNull();
    expect(
      githubSyncConflict(
        req({ 'X-Flowershow-Allow-GitHub-Sync-Overwrite': 'false' }),
        synced,
      )?.status,
    ).toBe(409);
  });

  it('names the GitHub App repository when there is one', async () => {
    const res = githubSyncConflict(req(), {
      ghRepository: 'alice/old-name',
      installationRepositoryId: 'ir1',
      installationRepository: { repositoryFullName: 'alice/new-name' },
    });
    expect((await res!.json()).message).toContain('alice/new-name');
  });

  it('refuses an App-connected site even without ghRepository', () => {
    const res = githubSyncConflict(req(), {
      ghRepository: null,
      installationRepositoryId: 'ir1',
      installationRepository: { repositoryFullName: 'alice/notes' },
    });
    expect(res?.status).toBe(409);
  });
});
