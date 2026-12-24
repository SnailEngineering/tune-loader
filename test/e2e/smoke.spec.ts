import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { HIDDEN } from './helpers';

const electronPath = createRequire(import.meta.url)('electron') as unknown as string;

function smoke(env: Record<string, string> = {}) {
  const userData = mkdtempSync(join(tmpdir(), 'tl-smoke-'));
  try {
    return spawnSync(electronPath, ['.', '--smoke-test'], {
      env: {
        ...process.env,
        TUNE_LOADER_USER_DATA: userData,
        TUNE_LOADER_TEST_HIDDEN: HIDDEN,
        ...env,
      },
      encoding: 'utf8',
      timeout: 90_000,
    });
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
}

test('--smoke-test exits 0 when the app comes up', () => {
  const r = smoke();
  expect(r.stdout).toContain('smoke ok');
  expect(r.status).toBe(0);
});

test('--smoke-test exits 1 when the renderer fails to load', () => {
  const r = smoke({ TUNE_LOADER_TEST_BREAK_RENDERER: '1' });
  expect(r.stderr).toContain('smoke failed: renderer did not load');
  expect(r.status).toBe(1);
});
