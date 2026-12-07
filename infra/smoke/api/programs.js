'use strict';
/**
 * Heddle hosting smoke test #2 (NOT part of the product).
 *
 * Measures whether a hosted sandbox holding ALL the real protocol binaries (Phoenix Eternal / Ember /
 * Hawkeye / Flight / Flicker, Jupiter v6, Orca Whirlpool: ~18 MB of SBF ELF) fits a free-tier
 * Vercel Node function: bundle size, memory and duration. It only measures loading (plus one
 * garbage-data call per program to prove the loaded ELF is actually executable); it does NOT build any
 * Phoenix exchange state.
 *
 * The binaries are gitignored and never committed. They are placed in api/programs/ by
 * scripts/fetch-programs.mjs (build-time read-only mainnet fetch, sha256-checked against the repo lock,
 * or copied from the local harness cache) together with api/programs/MANIFEST.json.
 *
 * Query parameters:
 *   only=a,b      load only these program names
 *   exec=0        skip the one-call-per-program execution check
 *   snapshot=1    after loading, measure LiteSVM.toBytes() and LiteSVM.fromBytes() (+ one exec on the copy)
 *   reuse=1       keep the loaded world in module scope and reuse it on warm invocations
 */
const T0 = performance.now();

const fs = require('node:fs');
const path = require('node:path');
const C = require('../lib/common.js');

const native = C.loadNative();
const MODULE_TOP_LEVEL_MS = performance.now() - T0;
const PROGRAMS_DIR = path.join(__dirname, 'programs');
const GARBAGE = new Uint8Array([0xff]);

/** Module-scope cache used only when ?reuse=1 (models a warm sandbox instance keeping its world). */
let WORLD = null;

function readManifest() {
  const p = path.join(PROGRAMS_DIR, 'MANIFEST.json');
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

async function execOnce(litesvm, kit, svm, payer, id) {
  const t = performance.now();
  const tx = await C.buildTx(kit, svm, payer, kit.address(id), GARBAGE);
  const r = C.summarizeResult(litesvm, svm.sendTransaction(tx));
  return {
    ms: C.ms(performance.now() - t),
    failed: r.failed,
    error: r.error && (r.error.builtin_error || r.error.inner_printable || r.error.printable),
    custom_error_code: r.custom_error_code,
    compute_units_consumed: r.compute_units_consumed,
    log_lines: r.logs.slice(0, 3),
    invoked: r.logs.some((l) => /invoke \[1\]/.test(l)),
  };
}

module.exports = async function handler(req, res) {
  const tHandler = performance.now();
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');

  const url = new URL(req.url || '/', 'http://localhost');
  const q = url.searchParams;
  const only = q.get('only') ? new Set(q.get('only').split(',').map((s) => s.trim()).filter(Boolean)) : null;
  const doExec = q.get('exec') !== '0';
  const doSnapshot = q.get('snapshot') === '1';
  const reuse = q.get('reuse') === '1';

  const base = {
    kind: 'heddle-smoke/programs',
    instance: C.instanceInfo(req),
    runtime: { ...C.runtimeInfo(), dirname: __dirname },
    query: { only: only ? [...only] : null, exec: doExec, snapshot: doSnapshot, reuse },
    timings_ms: {
      module_load_litesvm_and_kit: C.ms(native.ms),
      module_top_level_total: C.ms(MODULE_TOP_LEVEL_MS),
    },
  };

  if (native.error) {
    res.statusCode = 500;
    res.end(JSON.stringify({ ok: false, stage: 'require(litesvm)', load_error: native.error, ...base }, null, 2));
    return;
  }
  const { litesvm, kit } = native;

  try {
    let manifest;
    try {
      manifest = readManifest();
    } catch (e) {
      res.statusCode = 500;
      res.end(
        JSON.stringify(
          { ok: false, stage: 'read api/programs/MANIFEST.json', error: C.serializeError(e), programs_dir_listing: safeList(PROGRAMS_DIR), ...base },
          null,
          2,
        ),
      );
      return;
    }

    const entries = manifest.entries.filter((e) => !only || only.has(e.name));
    const memStart = C.memory();
    const out = [];
    let svm;
    let payer;
    let worldReused = false;
    let svmMs = 0;

    if (reuse && WORLD && !only) {
      svm = WORLD.svm;
      payer = WORLD.payer;
      worldReused = true;
    } else {
      const tSvm = performance.now();
      svm = new litesvm.LiteSVM();
      svmMs = performance.now() - tSvm;
      payer = await kit.generateKeyPairSigner();
      svm.airdrop(payer.address, kit.lamports(10_000_000_000n));

      for (const e of entries) {
        const file = path.join(PROGRAMS_DIR, e.file);
        const rec = { name: e.name, program_id: e.program_id };
        const rssBefore = C.memory().rss_mb;
        const tRead = performance.now();
        const bytes = fs.readFileSync(file);
        rec.read_ms = C.ms(performance.now() - tRead);
        rec.bytes = bytes.length;
        rec.elf_magic_ok = bytes.length > 4 && bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46;
        rec.sha256_matches_lock = C.sha256(bytes) === e.locked_sha256;
        const tLoad = performance.now();
        try {
          svm.addProgram(kit.address(e.program_id), bytes);
          rec.load_ms = C.ms(performance.now() - tLoad);
          rec.loaded = true;
        } catch (err) {
          rec.load_ms = C.ms(performance.now() - tLoad);
          rec.loaded = false;
          rec.load_error = C.serializeError(err);
        }
        const acct = rec.loaded ? svm.getAccount(kit.address(e.program_id)) : null;
        rec.account_exists = !!(acct && acct.exists);
        rec.account_executable = !!(acct && acct.exists && acct.executable);
        const rssAfterLoad = C.memory().rss_mb;
        rec.rss_before_mb = rssBefore;
        rec.rss_after_load_mb = rssAfterLoad;
        rec.rss_delta_load_mb = C.ms(rssAfterLoad - rssBefore);
        if (doExec && rec.loaded) {
          try {
            rec.exec = await execOnce(litesvm, kit, svm, payer, e.program_id);
          } catch (err) {
            rec.exec = { error: C.serializeError(err) };
          }
          rec.rss_after_exec_mb = C.memory().rss_mb;
        }
        out.push(rec);
      }
      if (reuse && !only) WORLD = { svm, payer };
    }

    const tSnap = doSnapshot ? await snapshotProbe(litesvm, kit, svm, payer, entries) : null;

    const loaded = out.filter((r) => r.loaded);
    const totals = {
      programs_requested: entries.length,
      programs_loaded: loaded.length,
      bytes_loaded: loaded.reduce((a, r) => a + r.bytes, 0),
      mb_loaded: C.mb(loaded.reduce((a, r) => a + r.bytes, 0)),
      read_ms_sum: C.ms(out.reduce((a, r) => a + (r.read_ms || 0), 0)),
      load_ms_sum: C.ms(out.reduce((a, r) => a + (r.load_ms || 0), 0)),
      exec_ms_sum: C.ms(out.reduce((a, r) => a + ((r.exec && r.exec.ms) || 0), 0)),
      all_sha256_match_lock: out.length > 0 && out.every((r) => r.sha256_matches_lock),
      all_executed_via_invoke: doExec ? loaded.length > 0 && loaded.every((r) => r.exec && r.exec.invoked) : null,
      world_reused_from_warm_instance: worldReused,
    };
    const pass = !worldReused && out.length > 0 && loaded.length === entries.length && out.every((r) => r.account_executable);
    const body = {
      ok: true,
      verdict: worldReused
        ? 'REUSED: warm instance served the already-loaded world (see timings)'
        : pass
          ? `PASS: loaded ${loaded.length}/${entries.length} real protocol binaries (${totals.mb_loaded} MB) into one LiteSVM`
          : 'PARTIAL/FAIL: see programs[]',
      ...base,
      litesvm: { version: C.litesvmVersion(), native_packages_present: C.nativePackagesPresent() },
      manifest: { mode: manifest.mode, generated_at: manifest.generated_at, rpc_host: manifest.rpc_host },
      programs: out,
      totals,
      snapshot: tSnap,
      timings_ms: { ...base.timings_ms, svm_construct: C.ms(svmMs), handler_before_bundle_scan: C.ms(performance.now() - tHandler) },
      memory: { start: memStart, end: C.memory() },
    };
    body.bundle = C.bundleSize(process.cwd());
    body.timings_ms.handler_total = C.ms(performance.now() - tHandler);
    res.statusCode = 200;
    res.end(JSON.stringify(body, null, 2));
  } catch (e) {
    res.statusCode = 500;
    res.end(JSON.stringify({ ok: false, stage: 'run', error: C.serializeError(e), ...base, memory: C.memory() }, null, 2));
  }
};

function safeList(dir) {
  try {
    return fs.readdirSync(dir).slice(0, 50);
  } catch (e) {
    return `unreadable: ${e.code || e.message}`;
  }
}

/** Serialize the fully loaded world and restore it into a fresh LiteSVM. */
async function snapshotProbe(litesvm, kit, svm, payer, entries) {
  const r = {};
  try {
    const t1 = performance.now();
    const bytes = svm.toBytes();
    r.to_bytes_ms = C.ms(performance.now() - t1);
    r.snapshot_bytes = bytes.length;
    r.snapshot_mb = C.mb(bytes.length);
    const t2 = performance.now();
    const copy = litesvm.LiteSVM.fromBytes(bytes);
    r.from_bytes_ms = C.ms(performance.now() - t2);
    const probe = entries[0];
    if (probe) {
      const acct = copy.getAccount(kit.address(probe.program_id));
      r.restored_probe = { name: probe.name, exists: !!(acct && acct.exists), executable: !!(acct && acct.exists && acct.executable) };
      try {
        r.restored_exec = await execOnce(litesvm, kit, copy, payer, probe.program_id);
      } catch (err) {
        r.restored_exec = { error: C.serializeError(err) };
      }
    }
    r.rss_after_mb = C.memory().rss_mb;
  } catch (e) {
    r.error = C.serializeError(e);
  }
  return r;
}
