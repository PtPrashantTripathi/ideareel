import { fitTextOnNLines, measureText } from '@remotion/layout-utils';
import { balanceLines } from './balance.ts';

// Text fitting. Uses the browser's real font metrics, so it must run in Chrome AFTER the font has loaded (FontGate).
// Rule from the design: text is sized between the role's min and max; it is NEVER shrunk below min. If it still does not fit,
// the text is rendered at min and the overflow is reported (the `check` command turns any report into a failed gate).

export interface FitRequest {
  text: string;
  maxLines: number;
  maxBoxWidth: number;
  fontFamily: string;
  fontWeight: number;
  /** type-scale bounds in px for this role and format */
  min: number;
  max: number;
}

export interface FitResult {
  fontSize: number;
  lines: string[];
  /** true when even `min` px needs more than maxLines lines (or a single word is wider than the box) */
  overflow: boolean;
}

/** Width in px of `text` drawn in the given font (the browser's real metrics: call after the fonts have loaded). */
export function textWidth(text: string, fontFamily: string, fontWeight: number, fontSize: number): number {
  return measureText({ text, fontFamily, fontWeight, fontSize, validateFontIsLoaded: true }).width;
}

export function fitText(req: FitRequest): FitResult {
  const fitted = fitTextOnNLines({
    text: req.text,
    maxLines: req.maxLines,
    maxBoxWidth: req.maxBoxWidth,
    fontFamily: req.fontFamily,
    fontWeight: req.fontWeight,
    maxFontSize: req.max,
    validateFontIsLoaded: true,
  });
  if (fitted.fontSize >= req.min) {
    const fontSize = Math.min(req.max, Math.floor(fitted.fontSize));
    // same font size and line count as the greedy fit, with the breaks moved so the last line is not an orphan
    const balanced = balanceLines(
      fitted.lines.join(' ').split(/\s+/),
      (text) => textWidth(text, req.fontFamily, req.fontWeight, fontSize),
      req.maxBoxWidth,
      fitted.lines.length,
    );
    return { fontSize, lines: balanced ?? fitted.lines, overflow: false };
  }

  // Below the readable minimum: render at min, wrap greedily with the same metrics, and flag overflow if lines exceed the limit.
  const lines = greedyWrap(req);
  return { fontSize: req.min, lines, overflow: lines.length > req.maxLines };
}

function greedyWrap(req: FitRequest): string[] {
  const probe = document.createElement('span');
  probe.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font-family:${req.fontFamily};font-weight:${req.fontWeight};font-size:${req.min}px`;
  document.body.appendChild(probe);
  const width = (s: string): number => {
    probe.textContent = s;
    return probe.getBoundingClientRect().width;
  };
  const lines: string[] = [];
  let current = '';
  for (const word of req.text.split(/\s+/)) {
    const candidate = current === '' ? word : `${current} ${word}`;
    if (width(candidate) <= req.maxBoxWidth || current === '') current = candidate;
    else {
      lines.push(current);
      current = word;
    }
  }
  if (current !== '') lines.push(current);
  document.body.removeChild(probe);
  return lines;
}
