// Layout events. Templates call reportLayout() when text overflows or a target is unknown; the `check` command renders every
// shot's settled frame in both formats, collects these console lines (Remotion forwards browser logs) and fails on any issue.
// Logging is a side effect OUTSIDE the picture, so it does not break frame purity.

export type LayoutIssueCode = 'overflow' | 'out_of_safe' | 'overlap' | 'unknown_target' | 'missing_font' | 'budget';

export interface LayoutIssue {
  code: LayoutIssueCode;
  shotId: string;
  format: string;
  slot?: string;
  detail: string;
}

export const LAYOUT_LOG_PREFIX = 'IDEAREEL_LAYOUT ';

export function reportLayout(issue: LayoutIssue): void {
  console.log(`${LAYOUT_LOG_PREFIX}${JSON.stringify(issue)}`);
}

/** Parse one browser console line; null when it is not a layout event. */
export function parseLayoutLine(line: string): LayoutIssue | null {
  const at = line.indexOf(LAYOUT_LOG_PREFIX);
  if (at < 0) return null;
  try {
    return JSON.parse(line.slice(at + LAYOUT_LOG_PREFIX.length)) as LayoutIssue;
  } catch {
    return null;
  }
}
