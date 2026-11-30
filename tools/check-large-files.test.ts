import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { findLargeFiles } from './check-large-files.ts';

describe('findLargeFiles', () => {
  it('flags files over the general limit and the tighter stills limit, and skips ignored dirs', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ideareel-large-'));
    const limits = { maxBytes: 1000, stillsMaxBytes: 100 };
    mkdirSync(path.join(dir, 'fixtures', 'stills'), { recursive: true });
    mkdirSync(path.join(dir, 'node_modules', 'x'), { recursive: true });
    mkdirSync(path.join(dir, 'src'), { recursive: true });
    writeFileSync(path.join(dir, 'src', 'ok.txt'), 'a'.repeat(900));
    writeFileSync(path.join(dir, 'src', 'big.bin'), 'a'.repeat(1500));
    writeFileSync(path.join(dir, 'fixtures', 'stills', 'still.png'), 'a'.repeat(150));
    writeFileSync(path.join(dir, 'node_modules', 'x', 'huge.bin'), 'a'.repeat(5000));

    const found = findLargeFiles(dir, limits).map((f) => f.file).sort();
    expect(found).toEqual(['fixtures/stills/still.png', 'src/big.bin']);
  });

  it('reports nothing for the repository itself', () => {
    const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
    expect(findLargeFiles(root)).toEqual([]);
  });
});
