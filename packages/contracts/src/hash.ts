// Node-only hashing. Import via "@ideareel/contracts/node" so browser bundles (Remotion) never see node:crypto.
import { createHash } from 'node:crypto';
import { canonicalJson } from './canonical.ts';

export function sha256(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

/** sha256 of the canonical JSON of any plain value. */
export function hashOf(value: unknown): string {
  return sha256(canonicalJson(value));
}

/** First `length` hex characters of hashOf(value); for readable ids, never for security. */
export function shortHash(value: unknown, length = 12): string {
  return hashOf(value).slice(0, length);
}
