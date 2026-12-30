import { expect, it } from 'vitest';
import { normalizeEmail } from './normalize-email';

it.each([
  [' Ada@Example.com ', 'ada@example.com'],
  ['ada+tag@example.com', 'ada+tag@example.com'],
  ["o'neil@mail.example.co.uk", "o'neil@mail.example.co.uk"],
  ['a_b-c@sub.example.com', 'a_b-c@sub.example.com'],
  ['a..b@docomo.ne.jp', 'a..b@docomo.ne.jp'],
  ['a.@docomo.ne.jp', 'a.@docomo.ne.jp'],
  ['.a@example.com', '.a@example.com'],
  ['josé@example.com', 'josé@example.com'],
  ['Müller@web.de', 'müller@web.de'],
  ['☕@example.com', '☕@example.com'],
  ['a@münchen.de', 'a@münchen.de'],
  ['a@col·legi.cat', 'a@col·legi.cat'],
  ['a@xn--mnchen-3ya.de', 'a@xn--mnchen-3ya.de'],
  ['a@example.xn--p1ai', 'a@example.xn--p1ai'],
  ['a@उदाहरण.भारत', 'a@उदाहरण.भारत'], // has combining marks
  ['a@1-2.example.com', 'a@1-2.example.com'],
  ['\uFF41@example.com', 'a@example.com'], // full-width a
  [`${'a'.repeat(64)}@example.com`, `${'a'.repeat(64)}@example.com`],
  [`a@${'b'.repeat(63)}.com`, `a@${'b'.repeat(63)}.com`],
  ['a@my_host.example.com', 'a@my_host.example.com'],
  ['a@نامه\u200Cای.com', 'a@نامه\u200Cای.com'], // joiner in a Persian domain
])('accepts %s', (raw, expected) => {
  expect(normalizeEmail(raw)).toBe(expected);
});

it.each([
  'Name<a@b.com>',
  'x <a@mallmy.store>',
  'x\uFF1Ca@mallmy.store\uFF1E', // full-width < and >
  'a@mallmy.store.',
  'a@mallmy.store,b.com',
  'a@b.com@mallmy.store',
  'a@b.com,c@d.com',
  'a@b.com c@d.com',
  'a@b.com\r\nBcc: c@d.com',
  'a\r\nb@example.com',
  '"a"@mallmy.store',
  'a@localhost',
  '@example.com',
  'example.com',
  `a@${'a.'.repeat(10_000)}com`,
  `a@${'a.'.repeat(126)}com`, // every part is fine, the whole is too long
  'a\u200Bb@example.com',
  'a@exam\u200Bple.com',
  'a\u200Cb@example.com', // a joiner belongs in a domain only
  'a\u3164b@example.com', // invisible, yet a letter
  'a@exam\uFE0Fple.com', // invisible, yet a mark
  'a\u0000b@example.com',
  `${'a'.repeat(65)}@example.com`,
  `a@${'b'.repeat(64)}.com`,
  'a@.b.com',
  'a@b..com',
  'a@-b.com',
  'a@b-.com',
  'a@b.c',
  'a@b.123',
  'a@example.xn--',
  'a@[1.2.3.4]',
])('rejects %.40s', (raw) => {
  expect(() => normalizeEmail(raw)).toThrow('Invalid email address format.');
});
