import { beforeEach, expect, it, vi } from 'vitest';
import type * as DisposableEmail from './disposable-email';

const fetchMock = vi.fn();
const HOUR = 60 * 60 * 1000;

let isDisposableEmail: typeof DisposableEmail.isDisposableEmail;

beforeEach(async () => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(
    async () => new Response('gmail.com\nmallmy.store\nsharklasers.com'),
  );
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  // The list is cached in the module, so each test loads a fresh copy.
  vi.resetModules();
  ({ isDisposableEmail } = await import('./disposable-email'));
});

it.each([
  ['a@mallmy.store', true],
  ['a@sharklasers.com', true], // last line, no trailing newline
  ['a@MALLMY.STORE', true],
  ['a@mx.mallmy.store', true],
  ['a@babiloo-project.org', true], // our own list
  ['a@notmallmy.store', false],
  ['a@mallmy.store.example.com', false],
  ['a@example.com', false],
  ['a@gmail.com', false], // allowlist beats the public list
  ['a@joe.anonaddy.com', false],
])('%s -> %s', async (email, expected) => {
  expect(await isDisposableEmail(email)).toBe(expected);
});

it('lets people sign up when the list cannot be fetched, and retries', async () => {
  fetchMock.mockRejectedValueOnce(new Error('timeout'));
  expect(await isDisposableEmail('a@mallmy.store')).toBe(false);
  expect(await isDisposableEmail('a@mallmy.store')).toBe(true);
});

it('keeps the last list when a refresh fails', async () => {
  expect(await isDisposableEmail('a@mallmy.store', 0)).toBe(true);
  expect(await isDisposableEmail('a@mallmy.store', HOUR)).toBe(true);
  expect(fetchMock).toHaveBeenCalledTimes(1);

  fetchMock.mockResolvedValueOnce(new Response('oops', { status: 503 }));
  expect(await isDisposableEmail('a@mallmy.store', 13 * HOUR)).toBe(true);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
