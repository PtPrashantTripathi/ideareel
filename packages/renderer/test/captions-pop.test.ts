import { describe, expect, it } from 'vitest';
import { popChunks } from '../src/captions/Captions.tsx';

const words = (text: string) => text.split(' ').map((token, index) => ({ token, index }));

describe('pop caption chunks', () => {
  it('never shows more than three words or about 18 characters', () => {
    for (const c of popChunks(words('Every morning nine oclock sharp coffee then emails then more coffee'))) {
      expect(c.length).toBeLessThanOrEqual(3);
      expect(c.map((w) => w.token).join(' ').length).toBeLessThanOrEqual(18 + 8);
    }
  });

  it('keeps every word once and in order', () => {
    const input = words('Dana. Marcus. Priya. Greg. Linda. All fired.');
    expect(popChunks(input).flat().map((w) => w.index)).toEqual(input.map((w) => w.index));
  });

  it('ends a chunk at the end of a sentence', () => {
    const chunks = popChunks(words('Dana. Marcus. Priya.'));
    expect(chunks.map((c) => c.map((w) => w.token))).toEqual([['Dana.'], ['Marcus.'], ['Priya.']]);
  });

  it('is empty for no words', () => {
    expect(popChunks([])).toEqual([]);
  });
});
