// Canonical JSON: the single serialisation used for every cache key and content hash.
// Rules: object keys sorted by UTF-16 code unit (own serializer, so integer-like keys are NOT
// reordered by the JS engine), `undefined` object values dropped, no clocks, no randomness.
// Anything that cannot round-trip through JSON deterministically throws.
// Browser-safe (no node: imports); the sha256 half lives in ./hash.ts (node only).

export function canonicalJson(value: unknown): string {
  return serialize(value, '$');
}

function serialize(value: unknown, path: string): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value);
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number': {
      if (!Number.isFinite(value)) throw new TypeError(`canonicalJson: non-finite number at ${path}`);
      return JSON.stringify(Object.is(value, -0) ? 0 : value);
    }
    case 'object': {
      if (Array.isArray(value)) {
        const items = value.map((item, index) => {
          if (item === undefined) throw new TypeError(`canonicalJson: undefined array item at ${path}[${index}]`);
          return serialize(item, `${path}[${index}]`);
        });
        return `[${items.join(',')}]`;
      }
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) {
        throw new TypeError(`canonicalJson: only plain objects are allowed at ${path}`);
      }
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record)
        .filter((key) => record[key] !== undefined)
        .sort();
      const members = keys.map((key) => `${JSON.stringify(key)}:${serialize(record[key], `${path}.${key}`)}`);
      return `{${members.join(',')}}`;
    }
    default:
      throw new TypeError(`canonicalJson: unsupported ${typeof value} at ${path}`);
  }
}
