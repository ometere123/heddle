#!/usr/bin/env node
/**
 * Populate sandbox-data/programs/ with the REAL protocol binaries used by the hosted sandbox
 * (Phoenix Eternal/Ember/Hawkeye/Flight/Flicker, Jupiter v6, Orca Whirlpool). Read-only mainnet `getAccountInfo`
 * (ProgramData account, 45-byte loader header stripped), each binary verified against sandbox-data/programs.lock.json
 * (SHA-256). A binary that does not match the lock is NOT kept. Binaries are gitignored, never committed.
 *
 *   node scripts/fetch-programs.mjs [--from-dir <dir with <name>.so>]
 * RPC: HEDDLE_MAINNET_RPC_URL if set (never logged), else the public mainnet endpoint.
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'sandbox-data', 'programs');
const lockPath = join(root, 'sandbox-data', 'programs.lock.json');
const HEADER_LEN = 45;
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const args = process.argv.slice(2);
const fromDir = args.includes('--from-dir') ? resolve(args[args.indexOf('--from-dir') + 1]) : null;
const rpcUrl = process.env.HEDDLE_MAINNET_RPC_URL || 'https://api.mainnet-beta.solana.com';

async function fetchProgramData(address) {
  let last = 'unknown';
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const res = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getAccountInfo', params: [address, { encoding: 'base64', commitment: 'confirmed' }] }),
        signal: AbortSignal.timeout(90_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = await res.json();
      if (j.error) throw new Error(`RPC ${j.error.code}`);
      if (!j.result?.value) throw new Error('account not found');
      const data = Buffer.from(j.result.value.data[0], 'base64');
      if (data.length <= HEADER_LEN) throw new Error('programdata too small');
      return data.subarray(HEADER_LEN);
    } catch (e) {
      last = e.message;
      await sleep(700 * attempt);
    }
  }
  throw new Error(last);
}

mkdirSync(outDir, { recursive: true });
const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
let bad = 0;
for (const spec of lock.entries) {
  const dest = join(outDir, `${spec.name}.so`);
  try {
    if (existsSync(dest) && sha256(readFileSync(dest)) === spec.sha256) { console.log(`${spec.name.padEnd(16)} cached, lock match`); continue; }
    if (fromDir) copyFileSync(join(fromDir, `${spec.name}.so`), dest);
    else writeFileSync(dest, await fetchProgramData(spec.programdata_address));
    const got = sha256(readFileSync(dest));
    if (got !== spec.sha256) { rmSync(dest); throw new Error(`sha256 drift (got ${got.slice(0, 12)})`); }
    console.log(`${spec.name.padEnd(16)} ${spec.bytes} bytes, lock match`);
  } catch (e) {
    bad++;
    console.error(`${spec.name.padEnd(16)} FAILED: ${e.message}`);
  }
}
if (bad) process.exit(1);
