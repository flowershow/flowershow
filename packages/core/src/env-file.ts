const ENV_FILE = /^\.env(\.[\s\S]*)?$/i;
const ENV_TEMPLATE = /\.(example|sample|template|dist)$/i;

/**
 * Whether `path` is, or is inside, a `.env` or `.env.*` file or folder. These
 * are never served or listed. Templates such as `.env.example` are ordinary
 * files. The storage worker repeats this rule in apps/r2-gate-worker/src/gate.js.
 */
export function isEnvFile(path: string): boolean {
  return path
    .split(/[\\/]/)
    .some((name) => ENV_FILE.test(name) && !ENV_TEMPLATE.test(name));
}
