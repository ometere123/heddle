#!/usr/bin/env node
// Prepare the Heddle guard binary (and, for MCP-delivered Vercel deployments, the lockfile) for the smoke project.
//
//   node scripts/prepare.mjs            default. If assets/*.gz exist (Vercel deployment made through the MCP tools,
//                                       which can only carry small inline files) unpack them; otherwise copy the freshly
//                                       built guard from programs/heddle-guard/target/deploy.
//   node scripts/prepare.mjs --build    first run `cargo build-sbf` in programs/heddle-guard (needs `source ~/toolchain/env.sh`)
//   node scripts/prepare.mjs --guard P  copy the guard from path P instead of the default build output
//   node scripts/prepare.mjs --pack [--chunk N]  create assets/*.gz (optionally split into N-byte .part-NNN files that the
//                                       unpack step re-joins) and print SHA-1/size for Vercel's upload_file
//
// The guard's size, hash and params layout are never hard-coded here or in the functions: the functions measure
// whatever binary is bundled and report its size and SHA-256 at runtime. Nothing here is a secret.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const guardDir = resolve(root, '..', '..', 'programs', 'heddle-guard');
const defaultGuard = join(guardDir, 'target', 'deploy', 'heddle_guard.so');
const assets = join(root, 'assets');
const dest = join(root, 'api', 'heddle_guard.so');

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const val = (n) => (args.includes(n) ? resolve(args[args.indexOf(n) + 1]) : null);
const sha = (algo, b) => createHash(algo).update(b).digest('hex');

if (flag('--build')) {
  const r = spawnSync('cargo', ['build-sbf'], { cwd: guardDir, stdio: 'inherit' });
  if (r.status !== 0) {
    console.error('cargo build-sbf failed (is the toolchain on PATH? `source ~/toolchain/env.sh`)');
    process.exit(r.status ?? 1);
  }
}

mkdirSync(join(root, 'api'), { recursive: true });
const GUARD_ASSET = 'heddle_guard.so.gz';
const LOCK_ASSET = 'pnpm-lock.yaml.gz';

/** An asset is either one whole file or `<name>.part-000`, `.part-001`, ... re-joined in order. */
function readAsset(name) {
  const whole = join(assets, name);
  if (existsSync(whole)) return readFileSync(whole);
  const parts = existsSync(assets) ? readdirSync(assets).filter((f) => f.startsWith(`${name}.part-`)).sort() : [];
  return parts.length ? Buffer.concat(parts.map((f) => readFileSync(join(assets, f)))) : null;
}

if (flag('--pack')) {
  const src = val('--guard') ?? defaultGuard;
  if (!existsSync(src)) {
    console.error(`guard binary not found at ${src}; build it (--build) first`);
    process.exit(1);
  }
  const chunk = args.includes('--chunk') ? Number(args[args.indexOf('--chunk') + 1]) : 0;
  mkdirSync(assets, { recursive: true });
  for (const [from, name] of [
    [src, GUARD_ASSET],
    [join(root, 'pnpm-lock.yaml'), LOCK_ASSET],
  ]) {
    const raw = readFileSync(from);
    const gz = gzipSync(raw, { level: 9, mtime: 0 });
    console.log(`${name}: raw ${raw.length} B (sha256 ${sha('sha256', raw)}) -> gzip ${gz.length} B`);
    const pieces = chunk > 0 ? Array.from({ length: Math.ceil(gz.length / chunk) }, (_, i) => [`${name}.part-${String(i).padStart(3, '0')}`, gz.subarray(i * chunk, (i + 1) * chunk)]) : [[name, gz]];
    for (const [file, buf] of pieces) {
      writeFileSync(join(assets, file), buf);
      console.log(`  assets/${file} size=${buf.length} sha1=${sha('sha1', buf)}`);
    }
  }
  process.exit(0);
}

const packedGuard = readAsset(GUARD_ASSET);
if (packedGuard) {
  const raw = gunzipSync(packedGuard);
  writeFileSync(dest, raw);
  console.log(`unpacked assets/${GUARD_ASSET} -> api/heddle_guard.so (${raw.length} B, sha256 ${sha('sha256', raw)})`);
  const packedLock = readAsset(LOCK_ASSET);
  if (packedLock && !existsSync(join(root, 'pnpm-lock.yaml'))) {
    writeFileSync(join(root, 'pnpm-lock.yaml'), gunzipSync(packedLock));
    console.log(`unpacked assets/${LOCK_ASSET} -> pnpm-lock.yaml`);
  }
} else {
  const src = val('--guard') ?? defaultGuard;
  if (!existsSync(src)) {
    console.error(`guard binary not found at ${src}; run with --build (and \`source ~/toolchain/env.sh\`) or pass --guard <path>`);
    process.exit(1);
  }
  copyFileSync(src, dest);
  const raw = readFileSync(dest);
  console.log(`copied ${src} -> api/heddle_guard.so (${raw.length} B, sha256 ${sha('sha256', raw)})`);
}
