import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from './hex.ts';

/** SHA-256 of bytes -> lowercase hex (audited @noble/hashes; synchronous so swatches stay pure). */
export function sha256Hex(data: Uint8Array | string): string {
  return bytesToHex(sha256(typeof data === 'string' ? new TextEncoder().encode(data) : data));
}

export function sha256Bytes(data: Uint8Array | string): Uint8Array {
  return sha256(typeof data === 'string' ? new TextEncoder().encode(data) : data);
}
