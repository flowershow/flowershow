'use client';

import { LinkifyIt } from 'linkify-it';
import React from 'react';

const baseViewLinkStyle: React.CSSProperties = {
  color: '#1976d2',
  textDecoration: 'none',
};

const handleBaseViewLinkMouseEnter = (
  e: React.MouseEvent<HTMLAnchorElement>,
) => {
  e.currentTarget.style.textDecoration = 'underline';
};

const handleBaseViewLinkMouseLeave = (
  e: React.MouseEvent<HTMLAnchorElement>,
) => {
  e.currentTarget.style.textDecoration = 'none';
};

const linkifier = new LinkifyIt({ fuzzyLink: true, urlAuth: true })
  .add('//', null)
  .add('ftp:', null);

// A list property arrives as one string (`https://a.com/x,https://b.com/y`, or
// JSON in the list view). Commas and quotes are legal in a URL path, so split
// there first or the whole list becomes one broken link.
const LIST_SEPARATORS = /("|,(?=https?:\/\/|www\.|[^\s,/@]+@))/i;

const linkifySegment = (text: string, keyPrefix: number): React.ReactNode[] => {
  const nodes: React.ReactNode[] = [];
  let cursor = 0;

  for (const match of linkifier.match(text) ?? []) {
    // Only `www.` counts as a bare domain, so `dune.md` (`.md` is Moldova's
    // ccTLD) and `e.g. foo.com` stay text.
    const isBareDomain = match.schema === '';
    if (isBareDomain && !/^www\./i.test(match.text)) continue;

    const href = isBareDomain ? `https://${match.text}` : match.url;
    const isEmail = match.schema === 'mailto:';

    nodes.push(
      text.slice(cursor, match.index),
      <a
        key={`${keyPrefix}-${match.index}`}
        href={href}
        target={isEmail ? undefined : '_blank'}
        rel={isEmail ? undefined : 'noopener noreferrer'}
        style={baseViewLinkStyle}
        onMouseEnter={handleBaseViewLinkMouseEnter}
        onMouseLeave={handleBaseViewLinkMouseLeave}
      >
        {match.text}
      </a>,
    );
    cursor = match.lastIndex;
  }

  nodes.push(text.slice(cursor));
  return nodes;
};

/**
 * Turns http(s) URLs, bare `www.` URLs and email addresses inside plain text
 * into links, leaving the surrounding text intact.
 */
export function autolinkText(value: string): React.ReactNode {
  return <>{value.split(LIST_SEPARATORS).flatMap(linkifySegment)}</>;
}
