#!/usr/bin/env node
// Populate api/programs/ with the REAL protocol binaries and write api/programs/MANIFEST.json.
// Used (a) as the Vercel buildCommand and (b) locally.  The binaries are gitignored and never committed.
//
//   node scripts/fetch-programs.mjs [--allow-partial] [--from-dir <dir with <name>.so files>]
//
// Default mode reads each deployed ProgramData account from Solana mainnet over JSON-RPC (READ-ONLY:
// only getAccountInfo), strips the 45-byte upgradeable-loader header exactly like harness/src/programs.rs
// (trailing zeros are part of the ELF, never trimmed) and compares the SHA-256 with programs.lock.json
// (a copy of fixtures/programs.lock.json). A mismatch is recorded in the manifest (matches_lock=false),
// not hidden. RPC URL: HEDDLE_MAINNET_RPC_URL if set (never logged), else the public endpoint.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'api', 'programs');
const lockPath = existsSync(join(root, 'programs.lock.json')) ? join(root, 'programs.lock.json') : join(root, '..', '..', 'fixtures', 'programs.lock.json');
const HEADER_LEN = 45; // u32 tag + u64 slot + Option<Pubkey>
const PUBLIC_RPC = 'https://api.mainnet-beta.solana.com';

const args = process.argv.slice(2);
const allowPartial = args.includes('--allow-partial');
const fromDirIdx = args.indexOf('--from-dir');
const fromDir = fromDirIdx >= 0 ? resolve(args[fromDirIdx + 1]) : null;

const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function rpc(url, method, params) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const j = await res.json();
  if (j.error) throw new Error(`RPC ${j.error.code}: ${String(j.error.message).slice(0, 120)}`);
  return j.result;
}

async function fetchProgramData(url, address) {
  let last = 'unknown';
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const r = await rpc(url, 'getAccountInfo', [address, { encoding: 'base64', commitment: 'confirmed' }]);
      if (!r || !r.value) throw new Error('account not found');
      const data = Buffer.from(r.value.data[0], 'base64');
      if (data.length <= HEADER_LEN) throw new Error('programdata too small');
      return data;
    } catch (e) {
      last = e.message;
      await sleep(700 * attempt);
    }
  }
  throw new Error(last);
}

mkdirSync(outDir, { recursive: true });
mkdirSync(join(root, 'public'), { recursive: true }); // "Other" framework builds expect an output dir
const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
const rpcUrl = process.env.HEDDLE_MAINNET_RPC_URL || PUBLIC_RPC;
const rpcHost = new URL(rpcUrl).host;

const entries = [];
const failures = [];
for (const spec of lock.entries) {
  const file = `${spec.name}.so`;
  const dest = join(outDir, file);
  const t = Date.now();
  try {
    let elf;
    let slotFetched = null;
    if (fromDir) {
      copyFileSync(join(fromDir, file), dest);
      elf = readFileSync(dest);
    } else if (existsSync(dest) && sha256(readFileSync(dest)) === spec.sha256) {
      elf = readFileSync(dest); // already present and identical to the lock
    } else {
      const data = await fetchProgramData(rpcUrl, spec.programdata_address);
      slotFetched = Number(data.readBigUInt64LE(4));
      elf = data.subarray(HEADER_LEN);
      writeFileSync(dest, elf);
    }
    const sha = sha256(elf);
    entries.push({
      name: spec.name,
      program_id: spec.program_id,
      programdata_address: spec.programdata_address,
      file,
      bytes: elf.length,
      sha256: sha,
      locked_bytes: spec.bytes,
      locked_sha256: spec.sha256,
      matches_lock: sha === spec.sha256,
      locked_slot: spec.last_deployed_slot,
      fetched_slot: slotFetched,
    });
    console.log(`${spec.name.padEnd(16)} ${String(elf.length).padStart(9)} bytes  lock=${sha === spec.sha256 ? 'match' : 'DRIFT'}  ${Date.now() - t} ms`);
  } catch (e) {
    failures.push({ name: spec.name, error: e.message });
    console.error(`${spec.name.padEnd(16)} FAILED: ${e.message}`);
  }
}

const manifest = {
  generated_by: 'infra/smoke/scripts/fetch-programs.mjs',
  mode: fromDir ? 'local-dir' : 'build-time-rpc-fetch',
  rpc_host: fromDir ? null : rpcHost,
  generated_at: new Date().toISOString(),
  entries,
  failures,
};
writeFileSync(join(outDir, 'MANIFEST.json'), JSON.stringify(manifest, null, 2));
const total = entries.reduce((a, e) => a + e.bytes, 0);
console.log(`manifest: ${entries.length}/${lock.entries.length} programs, ${total} bytes, ${failures.length} failures`);
if (failures.length && !allowPartial) process.exit(1);
