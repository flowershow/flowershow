import { expect, it } from 'vitest';
import { normalizeEmail } from './normalize-email';

it.each([
  [' Ada@Example.com ', 'ada@example.com'],
  ['ada+tag@example.com', 'ada+tag@example.com'],
  ["o'neil@mail.example.co.uk", "o'neil@mail.example.co.uk"],
  ['josé@example.com', 'josé@example.com'],
])('accepts %s', (raw, expected) => {
  expect(normalizeEmail(raw)).toBe(expected);
});

it.each([
  'x<a@mallmy.store>',
  'x <a@mallmy.store>',
  'x\uFF1Ca@mallmy.store\uFF1E', // full-width < and >
  'a@mallmy.store.',
  'a@mallmy.store,b.com',
  'a@b.com@mallmy.store',
  '"a"@mallmy.store',
  'a@localhost',
  '@example.com',
  'example.com',
  `a@${'a.'.repeat(10_000)}com`,
])('rejects %.40s', (raw) => {
  expect(() => normalizeEmail(raw)).toThrow();
});
