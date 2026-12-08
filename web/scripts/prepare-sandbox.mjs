#!/usr/bin/env node
/** Copy the exported sandbox world (repo-root sandbox/, produced by `export_sandbox`) into sandbox-data/world/ so it is traced into the serverless bundle. */
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = process.env.HEDDLE_SANDBOX_DIR ? resolve(process.env.HEDDLE_SANDBOX_DIR) : resolve(root, '..', 'sandbox');
const dest = join(root, 'sandbox-data', 'world');
if (!existsSync(join(src, 'world.json'))) {
  console.warn(`prepare-sandbox: no world.json in ${src}; the sandbox API will answer engine_unavailable`);
  process.exit(0);
}
rmSync(dest, { recursive: true, force: true });
mkdirSync(dest, { recursive: true });
for (const f of ['world.json', 'golden.json']) cpSync(join(src, f), join(dest, f));
cpSync(join(src, 'conditions'), join(dest, 'conditions'), { recursive: true });
console.log(`prepare-sandbox: copied ${src} -> sandbox-data/world`);
