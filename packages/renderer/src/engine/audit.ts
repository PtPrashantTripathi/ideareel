import type { ResolvedTimeline } from '@ideareel/contracts';
import type { LayoutIssue } from '../layout/report.ts';

// Static layout audit: problems visible in the timeline JSON alone, with no browser. Runs before (and cheaper than) the rendered
// check. Pure.

export function staticLayoutIssues(timeline: Pick<ResolvedTimeline, 'scenes'>): LayoutIssue[] {
  const issues: LayoutIssue[] = [];
  for (const scene of timeline.scenes) {
    for (const shot of scene.shots) {
      const known = new Set(Object.keys(shot.text));
      for (const beat of shot.beats) {
        if (beat.target !== undefined && (beat.act === 'reveal' || beat.act === 'emphasize') && !known.has(beat.target)) {
          issues.push({ code: 'unknown_target', shotId: shot.id, format: 'both', slot: beat.target, detail: `beat "${beat.act}" at frame ${beat.frame} targets "${beat.target}", which this shot's template does not have` });
        }
        if (beat.frame < shot.from || beat.frame >= shot.from + shot.frames) {
          issues.push({ code: 'out_of_safe', shotId: shot.id, format: 'both', detail: `beat "${beat.act}" at frame ${beat.frame} is outside its shot [${shot.from}, ${shot.from + shot.frames})` });
        }
      }
      for (const [slot, text] of Object.entries(shot.text)) {
        if (text.trim() === '') issues.push({ code: 'overflow', shotId: shot.id, format: 'both', slot, detail: 'slot is empty' });
      }
    }
  }
  return issues;
}
