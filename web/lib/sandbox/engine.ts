/**
 * LiteSVM execution engine for the hosted sandbox. Loads the exported world bundle (sandbox/ at the repo root, produced by the Rust
 * exporter; spec docs/SANDBOX.md) and the pinned program binaries (sandbox-data/). While the bundle is absent every route answers
 * `engine_unavailable`: a missing engine is reported, never faked.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Engine } from './engine-types.ts';
import { SandboxError } from './service.ts';

export function bundleDir(): string {
  const candidates = [process.env.HEDDLE_SANDBOX_DIR, join(process.cwd(), 'sandbox-data', 'world'), join(process.cwd(), '..', 'sandbox')];
  for (const c of candidates) if (c && existsSync(join(c, 'world.json'))) return c;
  throw new SandboxError('engine_unavailable', 'The sandbox world bundle (world.json) is not present on this deployment.', 503);
}

let cached: Promise<Engine> | null = null;
export function getEngine(): Promise<Engine> {
  cached ??= (async () => {
    const dir = bundleDir();
    const { loadEngine } = await import('./litesvm-engine.ts');
    return loadEngine(dir);
  })().catch((e) => {
    cached = null;
    throw e;
  });
  return cached;
}
