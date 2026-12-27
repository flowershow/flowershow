import { beforeEach, expect, it, vi } from 'vitest';
import type * as DisposableEmail from './disposable-email';

const fetchMock = vi.fn();
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

let isDisposableEmail: typeof DisposableEmail.isDisposableEmail;

beforeEach(async () => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(
    async () =>
      new Response(
        'gmail.com\njoe.anonaddy.com\nmailinator.com\nmallmy.store\nsharklasers.com',
      ),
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

it('lets people sign up when the list cannot be fetched, and retries after 5 minutes', async () => {
  fetchMock.mockRejectedValueOnce(new Error('timeout'));
  expect(await isDisposableEmail('a@mallmy.store', 0)).toBe(false);
  expect(await isDisposableEmail('a@mallmy.store', 4 * MINUTE)).toBe(false);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(await isDisposableEmail('a@mallmy.store', 5 * MINUTE)).toBe(true);
});

it('shares one download between concurrent sign-ups', async () => {
  const results = await Promise.all(
    Array.from({ length: 5 }, () => isDisposableEmail('a@mallmy.store')),
  );
  expect(results).toEqual(Array(5).fill(true));
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('keeps the last list when a refresh fails', async () => {
  expect(await isDisposableEmail('a@mallmy.store', 0)).toBe(true);
  expect(await isDisposableEmail('a@mallmy.store', HOUR)).toBe(true);
  expect(fetchMock).toHaveBeenCalledTimes(1);

  fetchMock.mockResolvedValueOnce(new Response('oops', { status: 503 }));
  expect(await isDisposableEmail('a@mallmy.store', 13 * HOUR)).toBe(true);
  fetchMock.mockResolvedValueOnce(new Response('')); // 200, but not the list
  expect(await isDisposableEmail('a@mallmy.store', 14 * HOUR)).toBe(true);
  expect(fetchMock).toHaveBeenCalledTimes(3);
});
