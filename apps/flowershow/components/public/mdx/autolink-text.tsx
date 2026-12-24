'use client';

import LinkifyIt from 'linkify-it';
import React from 'react';

export const baseViewLinkStyle: React.CSSProperties = {
  color: '#1976d2',
  textDecoration: 'none',
};

export const handleBaseViewLinkMouseEnter = (
  e: React.MouseEvent<HTMLAnchorElement>,
) => {
  e.currentTarget.style.textDecoration = 'underline';
};

export const handleBaseViewLinkMouseLeave = (
  e: React.MouseEvent<HTMLAnchorElement>,
) => {
  e.currentTarget.style.textDecoration = 'none';
};

const linkifier = new LinkifyIt({
  fuzzyLink: true,
  fuzzyEmail: true,
  fuzzyIP: false,
})
  .add('//', null)
  .add('ftp:', null);

const isSupportedMatch = (match: LinkifyIt.Match): boolean => {
  if (
    match.schema === 'http:' ||
    match.schema === 'https:' ||
    match.schema === 'mailto:'
  ) {
    return true;
  }
  // Restrict bare domain matching to `www.` so content filenames such as
  // `dune.md` or `README.md` (`.md` is Moldova's ccTLD) are never linked.
  return match.schema === '' && /^www\./i.test(match.text);
};

const toSafeHref = (match: LinkifyIt.Match): string | null => {
  const href =
    match.schema === '' ? match.url.replace(/^http:/i, 'https:') : match.url;

  if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) {
    return href;
  }
  return null;
};

/**
 * Converts HTTP(S) URLs, bare `www.` URLs, and email addresses inside plain
 * text into clickable links while leaving surrounding text intact.
 */
export function autolinkText(value: string): React.ReactNode {
  if (!value) {
    return value;
  }

  const rawMatches = linkifier.match(value);
  if (!rawMatches || rawMatches.length === 0) {
    return value;
  }

  const matches = rawMatches.filter(isSupportedMatch);
  if (matches.length === 0) {
    return value;
  }

  const nodes: React.ReactNode[] = [];
  let cursor = 0;

  for (const match of matches) {
    const href = toSafeHref(match);
    if (!href) {
      continue;
    }

    if (match.index > cursor) {
      nodes.push(value.slice(cursor, match.index));
    }

    const isExternalWebUrl = /^https?:\/\//i.test(href);
    nodes.push(
      <a
        key={`${match.index}-${match.lastIndex}`}
        href={href}
        target={isExternalWebUrl ? '_blank' : undefined}
        rel={isExternalWebUrl ? 'noopener noreferrer' : undefined}
        style={baseViewLinkStyle}
        onMouseEnter={handleBaseViewLinkMouseEnter}
        onMouseLeave={handleBaseViewLinkMouseLeave}
      >
        {match.text}
      </a>,
    );

    cursor = match.lastIndex;
  }

  if (nodes.length === 0) {
    return value;
  }

  if (cursor < value.length) {
    nodes.push(value.slice(cursor));
  }

  return <>{nodes}</>;
}
