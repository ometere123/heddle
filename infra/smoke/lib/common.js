'use strict';
/**
 * Shared helpers for the Heddle hosting smoke functions (NOT part of the product).
 * Lives outside `api/` on purpose so Vercel does not expose it as an endpoint.
 *
 * Only an explicit allow-list of environment variables is ever reported: the Lambda environment
 * also contains AWS credentials, which must never be echoed.
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const ENV_ALLOWLIST = [
  'AWS_EXECUTION_ENV',
  'AWS_LAMBDA_FUNCTION_MEMORY_SIZE',
  'AWS_REGION',
  'VERCEL',
  'VERCEL_ENV',
  'VERCEL_REGION',
  'NODE_ENV',
  'NODE_OPTIONS',
  'TZ',
];

const mb = (n) => Math.round((n / 1048576) * 100) / 100;
const ms = (n) => Math.round(n * 1000) / 1000;
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function serializeError(e) {
  const out = { name: e && e.name, message: String((e && e.message) || e).slice(0, 2000) };
  if (e && e.code) out.code = String(e.code);
  if (e && e.cause) out.cause = String(e.cause && e.cause.message ? e.cause.message : e.cause).slice(0, 2000);
  if (e && Array.isArray(e.errors)) out.errors = e.errors.map((x) => String((x && x.message) || x).slice(0, 500));
  if (e && e.stack) out.stack = String(e.stack).split('\n').slice(0, 6);
  return out;
}

function memory() {
  const m = process.memoryUsage();
  return {
    rss_mb: mb(m.rss),
    heap_used_mb: mb(m.heapUsed),
    external_mb: mb(m.external),
    array_buffers_mb: mb(m.arrayBuffers),
    process_peak_rss_mb: mb(process.resourceUsage().maxRSS * 1024),
  };
}

function cgroupMemoryLimit() {
  for (const p of ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes']) {
    try {
      const v = fs.readFileSync(p, 'utf8').trim();
      return { path: p, value: v === 'max' ? 'max' : Number(v) };
    } catch {
      /* not readable in this sandbox */
    }
  }
  return null;
}

function glibcVersion() {
  try {
    const r = process.report && process.report.getReport();
    return (r && r.header && r.header.glibcVersionRuntime) || null;
  } catch {
    return null;
  }
}

function osPrettyName() {
  try {
    const m = /^PRETTY_NAME="?([^"\n]+)"?/m.exec(fs.readFileSync('/etc/os-release', 'utf8'));
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

/** Per-process identity so repeated calls show whether a warm instance was reused. */
const INSTANCE = { id: crypto.randomUUID(), bornAtMs: Date.now(), requests: 0 };

function instanceInfo(req) {
  INSTANCE.requests += 1;
  return {
    id: INSTANCE.id,
    request_number: INSTANCE.requests,
    cold: INSTANCE.requests === 1,
    process_uptime_s: Math.round(process.uptime() * 1000) / 1000,
    instance_age_ms: Date.now() - INSTANCE.bornAtMs,
    x_vercel_id: (req && req.headers && req.headers['x-vercel-id']) || null,
  };
}

function runtimeInfo() {
  return {
    node: process.version,
    node_abi_modules: process.versions.modules,
    v8: process.versions.v8,
    platform: process.platform,
    arch: process.arch,
    glibc: glibcVersion(),
    os: osPrettyName(),
    kernel: os.release(),
    cpus: os.cpus().length,
    os_total_mem_mb: mb(os.totalmem()),
    cgroup_memory_limit: cgroupMemoryLimit(),
    cwd: process.cwd(),
    env: Object.fromEntries(ENV_ALLOWLIST.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]])),
  };
}

/** Walk the deployed function root and total its size (uncompressed). Cached per instance. */
let BUNDLE_CACHE = null;
function bundleSize(root) {
  if (BUNDLE_CACHE) return { ...BUNDLE_CACHE, cached_in_instance: true };
  const t = performance.now();
  let total = 0;
  let files = 0;
  const all = [];
  const stack = [root];
  const seen = new Set();
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const p = path.join(dir, ent.name);
      try {
        const st = fs.lstatSync(p);
        if (st.isSymbolicLink()) continue; // count real files once, never follow links
        if (st.isDirectory()) {
          const key = `${st.dev}:${st.ino}`;
          if (!seen.has(key)) {
            seen.add(key);
            stack.push(p);
          }
        } else if (st.isFile()) {
          total += st.size;
          files += 1;
          all.push([p, st.size]);
        }
      } catch {
        /* vanished or unreadable */
      }
    }
  }
  all.sort((a, b) => b[1] - a[1]);
  BUNDLE_CACHE = {
    root,
    total_bytes: total,
    total_mb: mb(total),
    file_count: files,
    largest: all.slice(0, 12).map(([p, s]) => ({ path: path.relative(root, p), bytes: s })),
    scan_ms: ms(performance.now() - t),
  };
  return { ...BUNDLE_CACHE, cached_in_instance: false };
}

/** litesvm's `InstructionErrorFieldless` is a const enum (erased at runtime); names copied from litesvm@1.6.3 internal.d.ts. */
const BUILTIN_IX_ERRORS = [
  'GenericError', 'InvalidArgument', 'InvalidInstructionData', 'InvalidAccountData', 'AccountDataTooSmall',
  'InsufficientFunds', 'IncorrectProgramId', 'MissingRequiredSignature', 'AccountAlreadyInitialized',
  'UninitializedAccount', 'UnbalancedInstruction', 'ModifiedProgramId', 'ExternalAccountLamportSpend',
  'ExternalAccountDataModified', 'ReadonlyLamportChange', 'ReadonlyDataModified', 'DuplicateAccountIndex',
  'ExecutableModified', 'RentEpochModified', 'NotEnoughAccountKeys', 'AccountDataSizeChanged',
  'AccountNotExecutable', 'AccountBorrowFailed', 'AccountBorrowOutstanding', 'DuplicateAccountOutOfSync',
  'InvalidError', 'ExecutableDataModified', 'ExecutableLamportChange', 'ExecutableAccountNotRentExempt',
  'UnsupportedProgramId', 'CallDepth', 'MissingAccount', 'ReentrancyNotAllowed', 'MaxSeedLengthExceeded',
  'InvalidSeeds', 'InvalidRealloc', 'ComputationalBudgetExceeded', 'PrivilegeEscalation',
  'ProgramEnvironmentSetupFailure', 'ProgramFailedToComplete', 'ProgramFailedToCompile', 'Immutable',
  'IncorrectAuthority', 'AccountNotRentExempt', 'InvalidAccountOwner', 'ArithmeticOverflow',
  'UnsupportedSysvar', 'IllegalOwner', 'MaxAccountsDataAllocationsExceeded', 'MaxAccountsExceeded',
  'MaxInstructionTraceLengthExceeded', 'BuiltinProgramsMustConsumeComputeUnits', 'BorshIoError',
];

/** litesvm returns napi class instances; probe defensively and keep a printable fallback. */
function describeInstructionError(err) {
  const out = { printable: null, instruction_index: null, custom_code: null, builtin_error: null };
  try {
    out.printable = String(err && err.toString ? err.toString() : err).slice(0, 300);
  } catch {
    /* ignore */
  }
  try {
    if (err && typeof err.index !== 'undefined') out.instruction_index = Number(err.index);
    const inner = err && (typeof err.err === 'function' ? err.err() : err.error !== undefined ? err.error : err.err);
    if (inner !== undefined && inner !== null) {
      out.inner_printable = String(inner.toString ? inner.toString() : inner).slice(0, 300);
      if (typeof inner === 'number' && BUILTIN_IX_ERRORS[inner]) out.builtin_error = BUILTIN_IX_ERRORS[inner];
      const code = inner.code !== undefined ? inner.code : inner.custom;
      if (code !== undefined) out.custom_code = Number(code);
    }
  } catch {
    /* ignore */
  }
  return out;
}

/** Result of sending one transaction, flattened to JSON-safe values. */
function summarizeResult(litesvm, result) {
  const failed = result instanceof litesvm.FailedTransactionMetadata;
  const meta = failed ? result.meta() : result;
  const logs = meta.logs();
  const errInfo = failed ? describeInstructionError(result.err()) : null;
  const logHex = logs.find((l) => /custom program error: 0x[0-9a-f]+/i.test(l)) || null;
  const logCode = logHex ? parseInt(/0x([0-9a-f]+)/i.exec(logHex)[1], 16) : null;
  return {
    failed,
    custom_error_code: errInfo && errInfo.custom_code !== null ? errInfo.custom_code : logCode,
    custom_error_code_from_logs: logCode,
    error: errInfo,
    compute_units_consumed: Number(meta.computeUnitsConsumed()),
    logs,
  };
}

/** Build + sign a v0 transaction with a single no-account instruction. */
async function buildTx(kit, svm, payer, programId, data) {
  const ix = { programAddress: programId, accounts: [], data };
  const message = kit.pipe(
    kit.createTransactionMessage({ version: 0 }),
    (m) => kit.setTransactionMessageFeePayerSigner(payer, m),
    (m) => svm.setTransactionMessageLifetimeUsingLatestBlockhash(m),
    (m) => kit.appendTransactionMessageInstruction(ix, m),
  );
  return kit.signTransactionMessageWithSigners(message);
}

/** Load litesvm + kit once at module scope; never throw (a bare 500 hides the cause). */
function loadNative() {
  const t = performance.now();
  try {
    const litesvm = require('litesvm');
    const kit = require('@solana/kit');
    return { litesvm, kit, error: null, ms: performance.now() - t };
  } catch (e) {
    return { litesvm: null, kit: null, error: serializeError(e), ms: performance.now() - t };
  }
}

function litesvmVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(path.dirname(require.resolve('litesvm')), '..', 'package.json'), 'utf8')).version;
  } catch {
    return null;
  }
}

function nativePackagesPresent() {
  const out = [];
  try {
    const dir = path.join(path.dirname(require.resolve('litesvm')), '..', '..');
    for (const name of ['litesvm-linux-x64-gnu', 'litesvm-linux-x64-musl']) {
      try {
        const pj = JSON.parse(fs.readFileSync(path.join(dir, name, 'package.json'), 'utf8'));
        out.push({ name, version: pj.version });
      } catch {
        /* not present in this layout */
      }
    }
  } catch {
    /* ignore */
  }
  return out;
}

module.exports = {
  mb,
  ms,
  sha256,
  serializeError,
  memory,
  runtimeInfo,
  instanceInfo,
  bundleSize,
  summarizeResult,
  buildTx,
  loadNative,
  litesvmVersion,
  nativePackagesPresent,
};
