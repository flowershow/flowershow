export async function getGitHubInstallationToken(githubInstallationId, env) {
  const jwt = await generateGitHubAppJWT(
    env.GITHUB_APP_ID,
    env.GITHUB_APP_PRIVATE_KEY,
  );

  const response = await fetch(
    `https://api.github.com/app/installations/${githubInstallationId}/access_tokens`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${jwt}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'flowershow-worker',
      },
    },
  );

  if (!response.ok) {
    const body = await response.text();
    throw new Error(
      `Failed to get GitHub installation token: ${response.status} ${response.statusText} — ${body}`,
    );
  }

  const data = await response.json();
  return data.token;
}

export async function fetchGitHubRepoTree(ghRepository, ghBranch, token) {
  const resp = await githubFetch(
    `/repos/${ghRepository}/git/trees/${encodeURIComponent(ghBranch)}?recursive=1`,
    token,
  );
  return resp.json();
}

/** The site's config.json can't be used. The message is shown to the site owner. */
export class InvalidSiteConfigError extends Error {}

/**
 * The site's config.json at `configPath`, read from the same commit as
 * `gitHubTree` so the two always belong together. Returns {} when the tree has
 * no such file. A failed request throws. A file that can't be used throws an
 * InvalidSiteConfigError, whose message must not quote the file: the publish
 * status of a public site shows it to anyone.
 */
export async function fetchGitHubConfig(
  ghRepository,
  gitHubTree,
  configPath,
  token,
) {
  const item = gitHubTree.tree.find(
    ({ path, type }) => path === configPath && type !== 'tree',
  );
  if (!item) return {};
  const stream = await fetchGitHubFileStream(ghRepository, item.sha, token);
  const bytes = await new Response(stream).arrayBuffer();

  let config;
  try {
    // `fatal`: replaced characters would leave paths that match no file.
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (!text.trim()) return {};
    config = JSON.parse(text);
  } catch {
    throw new InvalidSiteConfigError(
      'config.json is not valid UTF-8 JSON, so nothing was published. Fix it and push again.',
    );
  }
  if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    throw new InvalidSiteConfigError(
      'config.json must contain a JSON object, so nothing was published. Fix it and push again.',
    );
  }
  for (const key of ['contentInclude', 'contentExclude']) {
    const paths = config[key] ?? [];
    if (!Array.isArray(paths) || paths.some((p) => typeof p !== 'string')) {
      throw new InvalidSiteConfigError(
        `${key} in config.json must be a list of paths, so nothing was published. Fix it and push again.`,
      );
    }
  }
  return config;
}

/** The blob's raw bytes as a stream, so large files are never held in memory. */
export async function fetchGitHubFileStream(ghRepository, fileSha, token) {
  const resp = await githubFetch(
    `/repos/${ghRepository}/git/blobs/${fileSha}`,
    token,
    'application/vnd.github.raw+json',
  );
  return resp.body;
}

function derLength(len) {
  if (len < 0x80) return new Uint8Array([len]);
  if (len < 0x100) return new Uint8Array([0x81, len]);
  return new Uint8Array([0x82, (len >> 8) & 0xff, len & 0xff]);
}

function derTLV(tag, value) {
  const lenBytes = derLength(value.length);
  const out = new Uint8Array(1 + lenBytes.length + value.length);
  out[0] = tag;
  out.set(lenBytes, 1);
  out.set(value, 1 + lenBytes.length);
  return out;
}

function concatBytes(...arrays) {
  const total = arrays.reduce((n, a) => n + a.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrays) {
    out.set(a, off);
    off += a.length;
  }
  return out;
}

// Web Crypto only accepts PKCS#8; GitHub generates PKCS#1 (BEGIN RSA PRIVATE KEY).
// Wrap PKCS#1 DER in a PKCS#8 PrivateKeyInfo envelope.
function pkcs1ToPkcs8(pkcs1Der) {
  const algorithmId = new Uint8Array([
    0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01,
    0x01, 0x05, 0x00,
  ]);
  const version = new Uint8Array([0x02, 0x01, 0x00]);
  return derTLV(
    0x30,
    concatBytes(version, algorithmId, derTLV(0x04, pkcs1Der)),
  );
}

async function generateGitHubAppJWT(appId, privateKeyBase64) {
  const now = Math.floor(Date.now() / 1000);

  const toB64Url = (str) =>
    btoa(str).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  const objToB64Url = (obj) => toB64Url(JSON.stringify(obj));

  const header = objToB64Url({ alg: 'RS256', typ: 'JWT' });
  // iat is back-dated 60s to account for clock skew
  const payload = objToB64Url({ iat: now - 60, exp: now + 600, iss: appId });
  const message = `${header}.${payload}`;

  const pemStr = atob(privateKeyBase64);
  const pemBody = pemStr
    .replace(/-----BEGIN[^-]+-----/g, '')
    .replace(/-----END[^-]+-----/g, '')
    .replace(/\s/g, '');
  const rawDer = Uint8Array.from(atob(pemBody), (c) => c.charCodeAt(0));
  const keyDer = pemStr.includes('BEGIN RSA PRIVATE KEY')
    ? pkcs1ToPkcs8(rawDer)
    : rawDer;

  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    keyDer.buffer,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );

  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    new TextEncoder().encode(message),
  );

  const sigB64Url = btoa(String.fromCharCode(...new Uint8Array(signature)))
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  return `${message}.${sigB64Url}`;
}

/** GitHub refused a request because a rate limit is used up. */
export class GitHubRateLimitError extends Error {
  constructor(message, resetAt) {
    super(message);
    this.name = 'GitHubRateLimitError';
    // Time in ms since the epoch when GitHub accepts requests again.
    this.resetAt = resetAt;
  }
}

async function githubFetch(url, token, accept = 'application/vnd.github+json') {
  const response = await fetch(`https://api.github.com${url}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: accept,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'flowershow-worker',
    },
  });
  if (!response.ok) {
    const message = `GitHub API ${response.status} ${response.statusText}: ${url}`;
    const resetAt = rateLimitResetAt(response);
    if (resetAt !== null) throw new GitHubRateLimitError(message, resetAt);
    throw new Error(message);
  }
  return response;
}

/**
 * When a rate-limit refusal ends, in ms since the epoch, or null if the
 * response is not one. See
 * https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#exceeding-the-rate-limit
 */
function rateLimitResetAt(response) {
  if (response.status !== 403 && response.status !== 429) return null;
  const retryAfter = Number(response.headers.get('retry-after'));
  if (retryAfter > 0) return Date.now() + retryAfter * 1000;
  const reset = Number(response.headers.get('x-ratelimit-reset'));
  if (response.headers.get('x-ratelimit-remaining') === '0' && reset > 0) {
    return reset * 1000;
  }
  return null;
}

export async function computeGitBlobSha(content) {
  const header = new TextEncoder().encode(`blob ${content.length}\0`);
  const combined = new Uint8Array(header.length + content.length);
  combined.set(header);
  combined.set(content, header.length);
  return toHex(await crypto.subtle.digest('SHA-1', combined));
}

/**
 * Git blob SHA-1 of a stream of `size` bytes, hashed chunk by chunk so memory
 * stays flat whatever the file size. Also returns the first `headBytes` bytes.
 */
export async function hashGitBlobStream(stream, size, headBytes = 0) {
  const digest = new crypto.DigestStream('SHA-1');
  const writer = digest.getWriter();
  await writer.write(new TextEncoder().encode(`blob ${size}\0`));
  const headChunks = [];
  let headLength = 0;
  let total = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (headLength < headBytes) {
      const part = value.slice(0, headBytes - headLength);
      headChunks.push(part);
      headLength += part.length;
    }
    total += value.length;
    await writer.write(value);
  }
  await writer.close();
  if (total !== size) throw new Error(`Read ${total} of ${size} bytes`);

  const head = new Uint8Array(headLength);
  let offset = 0;
  for (const part of headChunks) {
    head.set(part, offset);
    offset += part.length;
  }
  return { sha: toHex(await digest.digest), head };
}

function toHex(buffer) {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
