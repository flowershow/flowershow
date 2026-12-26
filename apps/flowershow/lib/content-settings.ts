import { isPathVisible } from '@flowershow/core';
import { NextResponse } from 'next/server';
import type { SiteConfig } from '@/components/types';
import { fetchFile } from '@/lib/content-store';
import { sanitizeSiteConfig } from '@/lib/site-config-schema';
import prisma from '@/server/db';

const CONFIG_PATH = 'config.json';
const ALWAYS_PUBLISHED = new Set([CONFIG_PATH, 'custom.css']);

/**
 * Leaves out the files that Content Include and Content Exclude in the site
 * settings don't let a direct publish (fl, Obsidian plugin, chat, dashboard)
 * put on the site. The GitHub sync worker does the same in `plan-sync`.
 *
 * A key set in the site's config.json wins over the setting. The stored copy
 * tells which keys it sets. When this publish changes config.json, only its sha
 * is known, so files the settings leave out are held back unless they are
 * already published; the next publish has the full picture. When it removes
 * config.json, only the settings count.
 *
 * `published` holds at least those of `files` that are on the site. `replacing`
 * means every other file is removed from it, `deleting` lists files to remove.
 */
export async function applyContentSettings<
  T extends { path: string; sha: string },
>(
  siteId: string,
  files: T[],
  published: Map<string, { sha: string }>,
  {
    replacing = false,
    deleting = [],
  }: { replacing?: boolean; deleting?: string[] } = {},
): Promise<
  | { ok: true; files: T[]; excluded: string[] }
  | { ok: false; error: NextResponse }
> {
  const site = await prisma.site.findUnique({
    where: { id: siteId },
    select: { configJson: true },
  });
  let { contentInclude: includes, contentExclude: excludes } = readRules(
    site?.configJson,
  );
  if (!includes?.length && !excludes?.length) {
    return { ok: true, files, excluded: [] };
  }

  const sent = files.find((f) => f.path === CONFIG_PATH);
  const configRemoved = !sent && (replacing || deleting.includes(CONFIG_PATH));
  let configChanged = !!sent && published.get(CONFIG_PATH)?.sha !== sent.sha;
  if (!configChanged && !configRemoved) {
    const uploading = await prisma.publishFile.findFirst({
      where: {
        publish: { siteId, completedAt: null },
        path: CONFIG_PATH,
        status: 'uploading',
      },
      select: { id: true },
    });
    configChanged = !!uploading;
  }
  if (!configChanged && !configRemoved) {
    const fileRules = await readStoredRules(siteId);
    includes = fileRules.contentInclude ? [] : includes;
    excludes = fileRules.contentExclude ? [] : excludes;
  }

  const kept: T[] = [];
  const excluded: string[] = [];
  for (const file of files) {
    if (
      isPathVisible(file.path, includes ?? [], excludes ?? []) ||
      (configChanged && published.has(file.path))
    ) {
      kept.push(file);
    } else {
      excluded.push(file.path);
    }
  }

  // A new site's config.json goes through on its own: its rules may well allow
  // the rest.
  const isFirstPublish =
    configChanged &&
    [...published.keys()].every((path) => ALWAYS_PUBLISHED.has(path));
  // Say so when nothing is left to publish, and never empty a site over a
  // setting that matches nothing (or everything).
  if (
    excluded.length > 0 &&
    (kept.length === 0 ||
      (replacing &&
        !isFirstPublish &&
        kept.every((file) => ALWAYS_PUBLISHED.has(file.path))))
  ) {
    return {
      ok: false,
      error: NextResponse.json(
        {
          error: 'invalid_request',
          message:
            "This site's Content Include and Content Exclude settings leave out every file sent, so nothing was published. Change them in the site settings under Content.",
        },
        { status: 400 },
      ),
    };
  }
  return { ok: true, files: kept, excluded };
}

/** Malformed values count as not set; blank entries are dropped. */
function readRules(
  config: unknown,
): Pick<SiteConfig, 'contentInclude' | 'contentExclude'> {
  const { contentInclude, contentExclude } = sanitizeSiteConfig(config);
  const clean = (rules?: string[] | null) =>
    rules?.map((rule) => rule.trim()).filter(Boolean);
  return {
    contentInclude: clean(contentInclude),
    contentExclude: clean(contentExclude),
  };
}

async function readStoredRules(siteId: string) {
  const text = await fetchFile({ projectId: siteId, path: CONFIG_PATH });
  try {
    // fl and GitHub sync accept a byte order mark too.
    return readRules(text ? JSON.parse(text.replace(/^\uFEFF/, '')) : null);
  } catch {
    return {}; // invalid config.json: it sets nothing
  }
}
