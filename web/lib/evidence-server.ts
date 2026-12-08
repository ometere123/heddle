import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cache } from 'react';
import { parseEvidence, type Evidence } from './evidence.ts';

/**
 * Loads and re-validates the evidence bundle that `scripts/sync-evidence.mjs` copied into public/evidence/.
 * Runs at build time (static pages) and, in dev, per request. Throws a readable error if the bundle is missing or invalid.
 */
export const getEvidence = cache((): Evidence => {
  const p = join(process.cwd(), 'public', 'evidence', 'evidence.json');
  let text: string;
  try {
    text = readFileSync(p, 'utf8');
  } catch {
    throw new Error('public/evidence/evidence.json is missing. Run `pnpm evidence:sync` (it generates the dev fixture when no harness output exists).');
  }
  return parseEvidence(JSON.parse(text));
});
