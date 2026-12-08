import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEvidence, type Evidence } from '../lib/evidence.ts';

export const web = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** The harness output (read-only for the web app): `cd harness && cargo run --bin run_scenarios`. */
export const evidenceDir = process.env.HEDDLE_EVIDENCE_DIR ? resolve(process.env.HEDDLE_EVIDENCE_DIR) : join(web, '..', 'evidence');

let cached: Evidence | null = null;
export function loadEvidence(): Evidence {
  cached ??= parseEvidence(JSON.parse(readFileSync(join(evidenceDir, 'evidence.json'), 'utf8')));
  return cached;
}

export const rawEvidence = (): Record<string, unknown> => JSON.parse(readFileSync(join(evidenceDir, 'evidence.json'), 'utf8'));
export const readEvidenceFile = (relative: string): Uint8Array => new Uint8Array(readFileSync(join(evidenceDir, relative)));

export interface Golden {
  schema: string;
  receipt_len: number;
  pre_record_len: number;
  receipts: Array<{ name: string; record: { hex: string; sha256: string; decoded: Record<string, string | number> } }>;
  pre_records: Array<{ name: string; record: { hex: string } & Record<string, string> }>;
  errors: Array<{ code: number; name: string }>;
}
export const loadGolden = (): Golden => JSON.parse(readFileSync(join(evidenceDir, 'golden-vectors.json'), 'utf8')) as Golden;
