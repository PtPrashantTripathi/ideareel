import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { balanceLines } from '../src/layout/balance.ts';

const mono = (text: string): number => text.length * 10;
const words = (s: string): string[] => s.split(' ');

describe('balanceLines', () => {
  it('moves the break so the last line is not an orphan', () => {
    // greedy at 150 px would give "How Planes Stay" / "Up"
    expect(balanceLines(words('How Planes Stay Up'), mono, 150, 2)).toEqual(['How Planes', 'Stay Up']);
    expect(balanceLines(words('The four forces behind every flight'), mono, 280, 2)).toEqual(['The four forces', 'behind every flight']);
  });

  it('keeps the greedy result when it is already the narrowest', () => {
    expect(balanceLines(words('aaaa bbbb'), mono, 200, 2)).toEqual(['aaaa', 'bbbb']);
  });

  it('never exceeds the box and reports failure when it cannot fit', () => {
    expect(balanceLines(words('aaaaaaaa bbbbbbbb'), mono, 70, 2)).toBeNull(); // each word alone is 80 px: no valid split
    expect(balanceLines(words('a b c d'), mono, 1000, 1)).toBeNull(); // one line is the caller's no-op
    expect(balanceLines(words('a'), mono, 1000, 2)).toBeNull();
  });

  it('is a re-wrap: same words in the same order, same line count, every line within the box, widest line never wider than greedy', () => {
    fc.assert(
      fc.property(
        fc.array(fc.string({ minLength: 1, maxLength: 9, unit: fc.constantFrom(...'abcdefghij') }), { minLength: 2, maxLength: 16 }),
        fc.integer({ min: 2, max: 4 }),
        fc.integer({ min: 100, max: 400 }),
        (ws, wantedLines, maxWidth) => {
          const greedy: string[] = [];
          let current = '';
          for (const w of ws) {
            const candidate = current === '' ? w : `${current} ${w}`;
            if (mono(candidate) <= maxWidth || current === '') current = candidate;
            else {
              greedy.push(current);
              current = w;
            }
          }
          greedy.push(current);
          if (greedy.length !== wantedLines || greedy.some((l) => mono(l) > maxWidth)) return; // only configurations the greedy fit can satisfy
          const balanced = balanceLines(ws, mono, maxWidth, greedy.length);
          expect(balanced).not.toBeNull();
          expect(balanced!.join(' ')).toBe(ws.join(' '));
          expect(balanced!).toHaveLength(greedy.length);
          for (const line of balanced!) expect(mono(line)).toBeLessThanOrEqual(maxWidth);
          expect(Math.max(...balanced!.map(mono))).toBeLessThanOrEqual(Math.max(...greedy.map(mono)));
        },
      ),
    );
  });
});
