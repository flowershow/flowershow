import { describe, expect, it } from 'vitest';
import { isEnvFile } from './env-file';

describe('isEnvFile', () => {
  it.each([
    '.env',
    '/.env',
    '.ENV',
    '.env.local',
    '.env.a\nb',
    '.env.example.local',
    'app/.env.production',
    'app\\.env',
    '.env/config.txt',
  ])('%s: yes', (path) => expect(isEnvFile(path)).toBe(true));

  it.each([
    '.env.example',
    '.env.sample',
    'app/.env.template',
    '.env.dist',
    '.env.local.example',
    '.envrc',
    '.environment',
    'env',
    'my.env.md',
    'README.md',
  ])('%s: no', (path) => expect(isEnvFile(path)).toBe(false));
});
