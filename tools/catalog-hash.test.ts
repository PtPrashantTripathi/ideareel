import { describe, expect, it } from 'vitest';
import { loadCatalog } from '../packages/catalog/src/index.ts';
import { canonicalJson } from '../packages/contracts/src/index.ts';
import { sha256 } from '../packages/contracts/src/node.ts';

// The catalog may not import @ideareel/contracts (architecture rule), so it carries a private stable stringify.
// This test (tools/ may import both) proves that private copy is byte-identical to contracts' canonicalJson.
describe('catalog hash', () => {
  it('equals sha256(canonicalJson(data)) from @ideareel/contracts', () => {
    const c = loadCatalog();
    const data = { tokens: c.tokens, beatActs: c.beatActs, manifests: c.manifests };
    expect(c.hash).toBe(sha256(canonicalJson(data)));
  });
});
