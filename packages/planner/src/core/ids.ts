// Checking one id against its closed list, the way every validator reports it: L2_ID_CASE when only case or whitespace is off
// (autofix repairs it), L2_UNKNOWN_ID with the nearest allowed ids otherwise.
import type { Findings } from './findings.ts';
import { allowedOf, KIND_LABEL } from './kinds.ts';
import type { IdKind, Vocab } from './types.ts';
import { nearest, normalizeId } from './util.ts';

/**
 * The canonical id for `value`, or undefined when it names nothing. Reports through `out`; the caller keeps going with the
 * canonical id (when there is one) so a single wrong-case id does not hide the other findings of its shot.
 */
export function resolveId(out: Findings, vocab: Vocab, kind: IdKind, value: unknown, path: string): string | undefined {
  const allowed = allowedOf(kind, vocab);
  if (allowed === null) return typeof value === 'string' ? value : undefined;
  const label = KIND_LABEL[kind];
  if (typeof value !== 'string') {
    out.error('L2_UNKNOWN_ID', `${label} is missing`, { path, allowed: nearest('', allowed) });
    return undefined;
  }
  if (allowed.includes(value)) return value;
  const tidy = normalizeId(value);
  if (allowed.includes(tidy)) {
    out.error('L2_ID_CASE', `${label} ${JSON.stringify(value)} must be written exactly as the catalog id ${JSON.stringify(tidy)} (lowercase, no spaces)`, { path, allowed: [tidy] });
    return tidy;
  }
  out.error('L2_UNKNOWN_ID', `unknown ${label} ${JSON.stringify(value)}`, { path, allowed: nearest(value, allowed) });
  return undefined;
}
