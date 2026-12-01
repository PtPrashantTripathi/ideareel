// Balanced line breaking. Greedy wrapping (what fitTextOnNLines returns) fills each line before starting the next, which leaves
// one-word orphans ("How Planes Stay / Up"). Given the number of lines the greedy fit needed, this finds the break points that make
// the WIDEST line as narrow as possible (ties: least ragged), without ever exceeding maxWidth or adding a line. Pure: the caller
// supplies the width function (the browser's real font metrics in the renderer, a fake in tests).

export function balanceLines(words: readonly string[], widthOf: (text: string) => number, maxWidth: number, lineCount: number): string[] | null {
  const n = words.length;
  if (lineCount < 2 || n < 2 || n < lineCount) return null;

  const widthCache = new Map<string, number>();
  const lineWidth = (from: number, to: number): number => {
    const key = `${from}:${to}`;
    let w = widthCache.get(key);
    if (w === undefined) {
      w = widthOf(words.slice(from, to).join(' '));
      widthCache.set(key, w);
    }
    return w;
  };

  // best[k][j]: the best way to put the first j words on exactly k lines, as (widest line, sum of squared widths)
  interface Cell {
    widest: number;
    spread: number;
    from: number;
  }
  const best: (Cell | undefined)[][] = Array.from({ length: lineCount + 1 }, () => new Array<Cell | undefined>(n + 1).fill(undefined));
  best[0]![0] = { widest: 0, spread: 0, from: 0 };
  for (let k = 1; k <= lineCount; k++) {
    for (let j = k; j <= n; j++) {
      for (let i = k - 1; i < j; i++) {
        const prev = best[k - 1]![i];
        if (!prev) continue;
        const w = lineWidth(i, j);
        if (w > maxWidth + 0.5) continue;
        const candidate: Cell = { widest: Math.max(prev.widest, w), spread: prev.spread + w * w, from: i };
        const current = best[k]![j];
        if (!current || candidate.widest < current.widest - 0.5 || (Math.abs(candidate.widest - current.widest) <= 0.5 && candidate.spread < current.spread)) {
          best[k]![j] = candidate;
        }
      }
    }
  }
  if (!best[lineCount]![n]) return null;

  const lines: string[] = [];
  let j = n;
  for (let k = lineCount; k >= 1; k--) {
    const cell = best[k]![j]!;
    lines.unshift(words.slice(cell.from, j).join(' '));
    j = cell.from;
  }
  return lines;
}
