import { parseEvidence, type Evidence } from './evidence.ts';

let cached: Promise<Evidence> | null = null;

/** Fetches and re-validates the public evidence bundle in the browser (same schema and identities as the build). */
export function loadEvidenceClient(): Promise<Evidence> {
  if (!cached) {
    cached = fetch('/evidence/evidence.json', { cache: 'force-cache' })
      .then((r) => {
        if (!r.ok) throw new Error(`evidence.json: HTTP ${r.status}`);
        return r.json() as Promise<unknown>;
      })
      .then((j) => parseEvidence(j))
      .catch((err: unknown) => {
        cached = null;
        throw err;
      });
  }
  return cached;
}
