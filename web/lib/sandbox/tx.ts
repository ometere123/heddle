/** Minimal v0 transaction compiler/signer (address lookup tables supported). No dependency beyond node:crypto. */
import { createPrivateKey, randomBytes, sign as edSign, createPublicKey } from 'node:crypto';
import { b58encode } from './b58.ts';
import { base58Decode } from '../base58.ts';

export interface Meta { pubkey: string; isSigner: boolean; isWritable: boolean }
export interface Ix { programId: string; accounts: Meta[]; data: Uint8Array }
export interface AltTable { key: string; addresses: string[] }
export interface Signer { publicKey: string; secret: Uint8Array /* 32-byte seed */ }

const pkBytes = (s: string): Uint8Array => {
  const b = base58Decode(s);
  if (!b) throw new Error(`bad base58 ${s}`);
  const out = new Uint8Array(32);
  out.set(b, 32 - b.length);
  return out;
};

const shortvec = (n: number): number[] => {
  const o: number[] = [];
  for (;;) { const b = n & 0x7f; n >>= 7; if (n === 0) { o.push(b); break; } o.push(b | 0x80); }
  return o;
};

const PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');
const SPKI = Buffer.from('302a300506032b6570032100', 'hex');

export function signerFromSeed(seed: Uint8Array): Signer {
  const priv = createPrivateKey({ key: Buffer.concat([PKCS8, Buffer.from(seed)]), format: 'der', type: 'pkcs8' });
  const spki = createPublicKey(priv).export({ format: 'der', type: 'spki' }) as Buffer;
  return { publicKey: b58encode(new Uint8Array(spki.subarray(SPKI.length))), secret: seed };
}
export const randomSigner = (): Signer => signerFromSeed(randomBytes(32));

export interface CompiledTx { messageBytes: Uint8Array; signatures: Record<string, Uint8Array>; wireBytes: Uint8Array; size: number }

export function compileV0(payer: Signer, ixs: Ix[], alts: AltTable[], blockhash: string): CompiledTx {
  type F = { signer: boolean; writable: boolean };
  const flags = new Map<string, F>();
  const touch = (k: string, signer: boolean, writable: boolean) => {
    const f = flags.get(k) ?? { signer: false, writable: false };
    f.signer ||= signer;
    f.writable ||= writable;
    flags.set(k, f);
  };
  touch(payer.publicKey, true, true);
  const programs = new Set<string>();
  for (const ix of ixs) {
    programs.add(ix.programId);
    for (const m of ix.accounts) touch(m.pubkey, m.isSigner, m.isWritable);
    touch(ix.programId, false, false);
  }
  const lookups: { table: string; w: number[]; r: number[] }[] = [];
  const lutW: string[] = [];
  const lutR: string[] = [];
  const inStatic = new Set<string>();
  const altIndex = new Map<string, { t: number; i: number }>();
  alts.forEach((t, ti) => t.addresses.forEach((a, i) => { if (!altIndex.has(a)) altIndex.set(a, { t: ti, i }); }));
  const perTable = alts.map(() => ({ w: [] as number[], r: [] as number[] }));
  for (const [k, f] of flags) {
    const hit = altIndex.get(k);
    if (f.signer || programs.has(k) || k === payer.publicKey || !hit) { inStatic.add(k); continue; }
    (f.writable ? perTable[hit.t]!.w : perTable[hit.t]!.r).push(hit.i);
    (f.writable ? lutW : lutR).push(k);
  }
  alts.forEach((t, ti) => { const p = perTable[ti]!; if (p.w.length || p.r.length) lookups.push({ table: t.key, w: p.w, r: p.r }); });
  // Lookup key order = order tables are listed, writable then readonly per table; rebuild lists accordingly.
  const lutWList: string[] = [];
  const lutRList: string[] = [];
  for (const l of lookups) {
    const t = alts.find((x) => x.key === l.table)!;
    l.w.forEach((i) => lutWList.push(t.addresses[i]!));
    l.r.forEach((i) => lutRList.push(t.addresses[i]!));
  }
  const sw: string[] = [payer.publicKey];
  const sr: string[] = [];
  const nw: string[] = [];
  const nr: string[] = [];
  for (const k of inStatic) {
    if (k === payer.publicKey) continue;
    const f = flags.get(k)!;
    (f.signer ? (f.writable ? sw : sr) : f.writable ? nw : nr).push(k);
  }
  const statics = [...sw, ...sr, ...nw, ...nr];
  const all = [...statics, ...lutWList, ...lutRList];
  const idx = new Map(all.map((k, i) => [k, i]));
  const out: number[] = [0x80, sw.length + sr.length, sr.length, nr.length, ...shortvec(statics.length)];
  const body: number[] = [];
  for (const k of statics) body.push(...pkBytes(k));
  body.push(...pkBytes(blockhash));
  body.push(...shortvec(ixs.length));
  for (const ix of ixs) {
    body.push(idx.get(ix.programId)!, ...shortvec(ix.accounts.length), ...ix.accounts.map((m) => idx.get(m.pubkey)!), ...shortvec(ix.data.length), ...ix.data);
  }
  body.push(...shortvec(lookups.length));
  for (const l of lookups) body.push(...pkBytes(l.table), ...shortvec(l.w.length), ...l.w, ...shortvec(l.r.length), ...l.r);
  const messageBytes = Uint8Array.from([...out, ...body]);
  const priv = createPrivateKey({ key: Buffer.concat([PKCS8, Buffer.from(payer.secret)]), format: 'der', type: 'pkcs8' });
  const sig = new Uint8Array(edSign(null, messageBytes, priv));
  const wireBytes = Uint8Array.from([...shortvec(1), ...sig, ...messageBytes]);
  return { messageBytes, signatures: { [payer.publicKey]: sig }, wireBytes, size: wireBytes.length };
}
