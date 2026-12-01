// Small shared helpers. Everything read from disk or from a request is `unknown` until one of these has narrowed it.

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The elements of `value` that are plain objects (a malformed storyboard must not crash a read-only endpoint). */
export function recordsOf(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

/** The `code` of a Node error (ENOENT, EACCES, ...), the only part of one that is safe to show: its message holds paths. */
export function errorCode(error: unknown): string {
  return isRecord(error) && typeof error.code === 'string' ? error.code : 'unknown';
}
