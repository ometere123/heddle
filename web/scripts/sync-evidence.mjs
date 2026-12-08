#!/usr/bin/env node
/**
 * Copies the evidence bundle into `public/evidence/` after validating it against the contract.
 *
 *   node scripts/sync-evidence.mjs [--production]
 *
 * Source order: $HEDDLE_EVIDENCE_DIR, then ../evidence (the harness output: `cd harness && cargo run --bin run_scenarios`).
 *
 * `--production` (used by `prebuild`) FAILS if the chosen bundle has `dev_fixture: true`, unless
 * HEDDLE_ALLOW_DEV_FIXTURE=1 is set explicitly (local verification builds only; never for deployment).
 *
 * Validation (hard failures): zod schema + identities (lib/evidence.ts), every log file exists and matches
 * `logs_sha256` / `log_lines`, every receipt decodes (192 bytes, HDDLRCPT v2) and matches its sha256 and its
 * decoded JSON, every pre-record decodes (96 bytes, HDDLPRE1) and matches its JSON.
 * Soft findings (printed as warnings, never blocking): derived conventions such as the fee-adjusted deltas and the
 * summary counts recomputed from the scenario records.
 */
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EvidenceError, allResults, parseEvidence, softCheckEvidence } from '../lib/evidence.ts';
import { decodePreRecordHex, decodeReceiptHex, diffDecoded, diffPre } from '../lib/receipt.ts';
import { hexToBytes } from '../lib/hex.ts';

const here = dirname(fileURLToPath(import.meta.url));
const web = resolve(here, '..');
const production = process.argv.includes('--production');
const allowFixture = process.env.HEDDLE_ALLOW_DEV_FIXTURE === '1';
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const fail = (msg) => {
  console.error(`\nsync-evidence: ${msg}\n`);
  process.exit(1);
};

// ---- locate the source ------------------------------------------------------------------------
const candidates = [process.env.HEDDLE_EVIDENCE_DIR, join(web, '..', 'evidence')].filter(Boolean).map((p) => resolve(p));
const srcDir = candidates.find((d) => existsSync(join(d, 'evidence.json')));
if (!srcDir) {
  fail(`no evidence bundle found (looked in ${candidates.join(', ')}). Generate it with the harness:\n  cd harness && cargo run --bin run_scenarios`);
}
const jsonPath = join(srcDir, 'evidence.json');

// ---- validate ---------------------------------------------------------------------------------
const raw = readFileSync(jsonPath);
let evidence;
try {
  evidence = parseEvidence(JSON.parse(raw.toString('utf8')));
} catch (e) {
  fail(e instanceof EvidenceError ? e.message : `cannot read ${jsonPath}: ${e}`);
}
if (evidence.dev_fixture && production && !allowFixture) {
  fail(`${jsonPath} has dev_fixture: true. A development fixture must never be built for production.\n  Generate real evidence (cd harness && cargo run --bin run_scenarios) or, for a LOCAL verification build only, set HEDDLE_ALLOW_DEV_FIXTURE=1.`);
}
if (evidence.dev_fixture) console.warn('sync-evidence: WARNING the bundle is flagged dev_fixture: true');

const problems = [];
const logFiles = new Set();
const countLines = (buf) => buf.toString('utf8').split('\n').filter((l, i, a) => !(i === a.length - 1 && l === '')).length;
for (const sc of evidence.scenarios) {
  for (const r of allResults(sc)) {
    const where = `${sc.id}/${r.lane}`;
    for (const tx of r.txs) {
      logFiles.add(tx.logs_file);
      const p = join(srcDir, tx.logs_file);
      if (!existsSync(p)) {
        problems.push(`${where}: missing log file ${tx.logs_file}`);
        continue;
      }
      const buf = readFileSync(p);
      if (sha256(buf) !== tx.logs_sha256) problems.push(`${where}: ${tx.logs_file} sha256 differs from logs_sha256`);
      const lines = countLines(buf);
      if (lines !== tx.log_lines) problems.push(`${where}: ${tx.logs_file} has ${lines} lines, evidence says ${tx.log_lines}`);
    }
    if (r.receipt) {
      const d = decodeReceiptHex(r.receipt.hex);
      if (!d.ok) {
        problems.push(`${where}: receipt does not decode: ${d.reason}`);
      } else {
        const h = sha256(Buffer.from(hexToBytes(r.receipt.hex)));
        if (h !== r.receipt.sha256) problems.push(`${where}: receipt.sha256 is not the sha256 of the receipt bytes (${h.slice(0, 12)}...)`);
        const dif = diffDecoded(d.receipt, r.receipt.decoded);
        if (dif.length) problems.push(`${where}: receipt.decoded disagrees with the bytes in: ${dif.join(', ')}`);
      }
    }
    if (r.pre_record) {
      const d = decodePreRecordHex(r.pre_record.hex);
      if (!d.ok) {
        problems.push(`${where}: pre_record does not decode: ${d.reason}`);
      } else {
        const dif = diffPre(d.pre, r.pre_record);
        if (dif.length) problems.push(`${where}: pre_record JSON disagrees with the bytes in: ${dif.join(', ')}`);
      }
    }
  }
}
if (problems.length) fail(`evidence integrity problems:\n  - ${problems.join('\n  - ')}`);
const soft = softCheckEvidence(evidence);
if (soft.length) console.warn(`sync-evidence: ${soft.length} soft finding(s) (not blocking):\n  - ${soft.slice(0, 20).join('\n  - ')}`);

// ---- copy -------------------------------------------------------------------------------------
const dest = join(web, 'public', 'evidence');
rmSync(dest, { recursive: true, force: true });
mkdirSync(dest, { recursive: true });
writeFileSync(join(dest, 'evidence.json'), raw);
for (const f of logFiles) {
  mkdirSync(dirname(join(dest, f)), { recursive: true });
  cpSync(join(srcDir, f), join(dest, f));
}
// any extra files the harness ships next to evidence.json (golden vectors, README, ...), without overwriting
for (const name of readdirSync(srcDir)) {
  const p = join(srcDir, name);
  if (name === 'evidence.json' || name === 'logs' || statSync(p).isDirectory()) continue;
  if (/\.(md|txt|json)$/i.test(name)) cpSync(p, join(dest, name));
}
writeFileSync(
  join(dest, 'manifest.json'),
  JSON.stringify({ dev_fixture: evidence.dev_fixture, evidence_sha256: sha256(raw), scenarios: evidence.scenarios.length, lanes: evidence.lanes.map((l) => l.id), logs: logFiles.size }, null, 2) + '\n',
);

const tag = evidence.dev_fixture ? 'DEV FIXTURE (NOT REAL EVIDENCE)' : 'real evidence';
console.log(`sync-evidence: ${tag}: ${evidence.scenarios.length} scenarios x ${evidence.lanes.length} lanes, ${logFiles.size} logs -> public/evidence/ (sha256 ${sha256(raw).slice(0, 12)})`);
if (evidence.dev_fixture) console.warn('sync-evidence: the UI will show a red DEV FIXTURE banner. `pnpm build` refuses this bundle unless HEDDLE_ALLOW_DEV_FIXTURE=1.');
