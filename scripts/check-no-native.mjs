#!/usr/bin/env node
/**
 * Fail if any production dependency ships a native addon (PLAN §2: "zero native Node modules",
 * which is what lets us build armv7l/arm64 Pi packages from any CI host).
 * Dev-only tools (e.g. fsevents under vite) are allowed because they never ship.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = process.argv[2] ?? process.cwd();
const out = execFileSync('npm', ['ls', '--omit=dev', '--all', '--parseable'], {
  cwd: root,
  encoding: 'utf8',
  shell: process.platform === 'win32',
});
const pkgDirs = [...new Set(out.split(/\r?\n/).filter(Boolean))].filter((d) => d !== root);

function findNative(dir, depth = 0) {
  const hits = [];
  if (depth > 6) return hits;
  if (existsSync(join(dir, 'binding.gyp'))) hits.push(join(dir, 'binding.gyp'));
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue; // nested deps are listed separately
    const p = join(dir, name);
    let st;
    try {
      st = statSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) hits.push(...findNative(p, depth + 1));
    else if (name.endsWith('.node')) hits.push(p);
  }
  return hits;
}

const offenders = pkgDirs.flatMap((d) => findNative(d));
if (offenders.length) {
  console.error('Native addons found in production dependencies (not allowed, see PLAN §2):');
  for (const o of offenders) console.error(`  ${relative(root, o)}`);
  process.exit(1);
}
console.log(`OK: ${pkgDirs.length} production packages, no native addons.`);
