'use strict';
/**
 * Heddle hosting smoke test #1 (NOT part of the product).
 *
 * Question: can the native `litesvm` npm package run a real compiled SBF program inside a
 * Vercel Node.js function on the free Hobby plan?
 *
 * This function constructs a LiteSVM, loads the compiled Heddle guard program (api/heddle_guard.so,
 * bundled through vercel.json `includeFiles`), airdrops to a fresh keypair and sends a transaction
 * with deliberately malformed instruction data (one byte, 0xFF). The guard must reject it with its
 * custom error 6000 (GuardError::BadInstruction, crates/heddle-ix). Everything the answer depends on
 * is measured and returned as JSON: versions, platform, glibc, timings, memory, bundle size.
 */
const T0 = performance.now();

const fs = require('node:fs');
const path = require('node:path');
const C = require('../lib/common.js');

const GUARD_PROGRAM_ID = '3p6oKbkC3Ek9dstxLBxUMHZzNia34Dm7oo5Ty7ggYBdL';
const EXPECTED_ERROR = 6000; // GuardError::BadInstruction

const native = C.loadNative(); // module-scope: measures what a cold start pays for the native addon
const MODULE_TOP_LEVEL_MS = performance.now() - T0;

function candidates(file) {
  return [path.join(__dirname, file), path.join(process.cwd(), 'api', file), path.join(process.cwd(), file)];
}

module.exports = async function handler(req, res) {
  const tHandler = performance.now();
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');

  const base = {
    kind: 'heddle-smoke/litesvm',
    instance: C.instanceInfo(req),
    runtime: { ...C.runtimeInfo(), dirname: __dirname },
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
    const mem0 = C.memory();

    // --- locate + read the guard binary (proves includeFiles + path resolution) ---
    const tRead = performance.now();
    const tried = candidates('heddle_guard.so').map((p) => ({ path: p, exists: fs.existsSync(p) }));
    const found = tried.find((c) => c.exists);
    if (!found) {
      res.statusCode = 500;
      res.end(JSON.stringify({ ok: false, stage: 'locate heddle_guard.so', tried, ...base }, null, 2));
      return;
    }
    const soBytes = fs.readFileSync(found.path);
    const readMs = performance.now() - tRead;

    // --- construct the SVM ---
    const tSvm = performance.now();
    const svm = new litesvm.LiteSVM();
    const svmMs = performance.now() - tSvm;

    // --- load the program ---
    const programId = kit.address(GUARD_PROGRAM_ID);
    const tProg = performance.now();
    svm.addProgram(programId, new Uint8Array(soBytes));
    const progMs = performance.now() - tProg;
    const memAfterProgram = C.memory();

    // --- fresh payer + airdrop ---
    const tAir = performance.now();
    const payer = await kit.generateKeyPairSigner();
    const airdrop = svm.airdrop(payer.address, kit.lamports(1_000_000_000n));
    const airdropOk = !(airdrop instanceof litesvm.FailedTransactionMetadata);
    const airMs = performance.now() - tAir;

    // --- build + sign the malformed-instruction transaction ---
    const tBuild = performance.now();
    const tx = await C.buildTx(kit, svm, payer, programId, new Uint8Array([0xff]));
    const buildMs = performance.now() - tBuild;

    // --- execute ---
    const tSend = performance.now();
    const result = svm.sendTransaction(tx);
    const sendMs = performance.now() - tSend;
    const summary = C.summarizeResult(litesvm, result);

    const pass = summary.failed && summary.custom_error_code === EXPECTED_ERROR;
    const body = {
      ok: true,
      verdict: pass
        ? 'PASS: real SBF program executed in litesvm; guard rejected malformed data with custom error 6000 (BadInstruction)'
        : 'UNEXPECTED: see guard.tx',
      ...base,
      litesvm: { version: C.litesvmVersion(), native_packages_present: C.nativePackagesPresent() },
      guard: {
        program_id: GUARD_PROGRAM_ID,
        so_path_used: found.path,
        so_candidates_tried: tried,
        so_bytes: soBytes.length,
        so_sha256: C.sha256(soBytes),
        airdrop_ok: airdropOk,
        tx: { expected_custom_error: EXPECTED_ERROR, ...summary },
      },
      timings_ms: {
        ...base.timings_ms,
        read_guard_so: C.ms(readMs),
        svm_construct: C.ms(svmMs),
        program_load: C.ms(progMs),
        keygen_and_airdrop: C.ms(airMs),
        tx_build_and_sign: C.ms(buildMs),
        tx_send_execute: C.ms(sendMs),
        handler_before_bundle_scan: C.ms(performance.now() - tHandler),
      },
      memory: { before: mem0, after_program_load: memAfterProgram, after_tx: C.memory() },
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
