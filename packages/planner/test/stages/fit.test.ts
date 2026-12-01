import type { FitReport } from '@ideareel/contracts';
import { describe, expect, it } from 'vitest';
import { FIT_COVERAGE, FIT_DAMPING, decideFit, type FitScene } from '../../src/fit.ts';

// Algorithm F with synthetic FitReports: the compiler's measurements in, the planner's decision out. Every report is built from
// scene words and voice seconds, so the arithmetic of the expected numbers is visible in the test.

const SCENES: FitScene[] = [
  { id: 's1', kind: 'hook', locked: false },
  { id: 's2', kind: 'explain', locked: false },
  { id: 's3', kind: 'data', locked: false },
  { id: 's4', kind: 'story', locked: false },
  { id: 's5', kind: 'recap', locked: false },
  { id: 's6', kind: 'outro', locked: false },
];

/** words per scene at a speaking rate of `wps` words per second, the report's total = sum of voice seconds + 4 s of pauses. */
function report(words: readonly number[], targetS: number, wps = 2.5): FitReport {
  const scenes = words.map((w, i) => ({ id: `s${i + 1}`, frames: Math.round((w / wps) * 30), words: w, voiceSeconds: w / wps }));
  const actualS = scenes.reduce((sum, s) => sum + s.voiceSeconds, 0) + 4;
  const devPct = ((actualS - targetS) / targetS) * 100;
  const status: FitReport['status'] = actualS < 60 || actualS > 180 ? 'out_of_range' : Math.abs(devPct) > 15 ? (devPct > 0 ? 'trim' : 'expand') : 'ok';
  return { targetS, actualS, devPct, status, scenes, wpsByVoice: { 'voice.narrator_f': wps } };
}

describe('decideFit: when to stop', () => {
  it('is OK inside 15% of the target and inside 60-180 s, whatever the compiler status says', () => {
    const fit = report([25, 30, 30, 30, 30, 20], 90); // 165 words / 2.5 + 4 = 70 s -> -22% (not ok); use a 90 s case below
    expect(decideFit(SCENES, fit).action).not.toBe('ok');
    const near = report([40, 50, 50, 50, 50, 30], 90, 3); // 270 / 3 + 4 = 94 s -> +4%
    expect(near.status).toBe('ok');
    expect(decideFit(SCENES, near)).toMatchObject({ action: 'ok' });
    expect(decideFit(SCENES, { ...near, status: 'trim' })).toMatchObject({ action: 'ok' });
  });

  it('is not OK when the length is inside the tolerance but outside 60-180 s (a 40 s target is clamped to 60 s)', () => {
    const fit = report([20, 20, 20, 20, 20, 20], 50, 3); // 120 / 3 + 4 = 44 s, target 50 s: -12% but under 60 s
    expect(fit.actualS).toBeLessThan(60);
    expect(decideFit(SCENES, fit).action).toBe('rewrite');
  });
});

describe('decideFit: trimming', () => {
  // 40+45+44+43+38+30 = 240 words at 2.5 wps = 96 s + 4 = 100 s against a 70 s target (+43%)
  const fit = report([40, 45, 44, 43, 38, 30], 70);

  it('needs (aim - actual) * wps * 0.85 words and takes them from the longest scenes first, 35% at most each', () => {
    expect(fit.actualS).toBeCloseTo(100, 6);
    const decision = decideFit(SCENES, fit);
    if (decision.action !== 'rewrite') throw new Error(`expected a rewrite, got ${decision.action}`);
    // need = (70 - 100) * 2.5 * 0.85 = -63.75 -> -64 words
    expect(decision.needWords).toBe(Math.round((70 - 100) * 2.5 * FIT_DAMPING));
    expect(decision.needWords).toBe(-64);
    // s2 (45 words) gives min(floor(15.75), 33) = 15, s3 (44) gives 15, s4 (43) gives 15, then s1 (40) gives its cap of 14: 59 of 64 words,
    // which is past 90%, so s5 and s6 are left alone
    expect(decision.edits.map((e) => [e.id, e.fromWords, e.toWords])).toEqual([
      ['s2', 45, 30],
      ['s3', 44, 29],
      ['s4', 43, 28],
      ['s1', 40, 26],
    ]);
    expect(decision.coveredWords).toBe(59);
    expect(decision.coveredWords).toBeGreaterThanOrEqual(64 * FIT_COVERAGE);
    expect(decision.edits.every((e) => e.direction === 'trim' && e.toWords >= 12 && e.fromWords - e.toWords <= Math.floor(e.fromWords * 0.35))).toBe(true);
  });

  it('never trims a hook or an outro shorter than 18 words, and never below 12 words', () => {
    const short = report([17, 45, 44, 43, 38, 16], 70);
    const decision = decideFit(SCENES, short);
    expect(decision.action).toBe('rewrite');
    if (decision.action === 'rewrite') expect(decision.edits.map((e) => e.id)).not.toContain('s1');
    if (decision.action === 'rewrite') expect(decision.edits.map((e) => e.id)).not.toContain('s6');
    // a hook of 18 words or more may be trimmed; the scenes already at the 12-word minimum and the short outro cannot give anything
    const slow = decideFit(SCENES, report([30, 12, 12, 12, 12, 12], 60, 1));
    expect(slow).toMatchObject({ action: 'rewrite', coveredWords: 10 });
    if (slow.action === 'rewrite') expect(slow.edits).toEqual([{ index: 0, id: 's1', direction: 'trim', fromWords: 30, toWords: 20 }]);
  });

  it('skips locked scenes and takes the words from the others', () => {
    const locked = SCENES.map((s) => (s.id === 's2' || s.id === 's3' ? { ...s, locked: true } : s));
    const decision = decideFit(locked, fit);
    expect(decision.action).toBe('rewrite');
    if (decision.action === 'rewrite') expect(decision.edits.map((e) => e.id)).toEqual(['s4', 's1', 's5', 's6']);
  });
});

describe('decideFit: expanding', () => {
  // 120 words at 2.5 wps = 48 s + 4 = 52 s against a 90 s target (-42%, and under 60 s)
  const fit = report([20, 20, 20, 20, 20, 20], 90);

  it('adds words to the shortest explain, data and story scenes only, 40% at most each', () => {
    const decision = decideFit(SCENES, fit);
    if (decision.action !== 'rewrite') throw new Error(`expected a rewrite, got ${decision.action}`);
    // need = (90 - 52) * 2.5 * 0.85 = 80.75 -> 81 words; each of s2, s3, s4 can take 8 (40% of 20)
    expect(decision.needWords).toBe(81);
    expect(decision.edits.map((e) => [e.id, e.direction, e.fromWords, e.toWords])).toEqual([
      ['s2', 'expand', 20, 28],
      ['s3', 'expand', 20, 28],
      ['s4', 'expand', 20, 28],
    ]);
    expect(decision.edits.map((e) => e.id)).not.toContain('s1');
    expect(decision.edits.map((e) => e.id)).not.toContain('s5');
    expect(decision.edits.map((e) => e.id)).not.toContain('s6');
  });

  it('never grows a scene past 45 words', () => {
    const decision = decideFit(SCENES, report([20, 44, 20, 20, 20, 20], 90));
    if (decision.action !== 'rewrite') throw new Error('expected a rewrite');
    const s2 = decision.edits.find((e) => e.id === 's2');
    expect(s2?.toWords).toBeLessThanOrEqual(45);
  });

  it('is stuck, with a reason, when every candidate is locked or full', () => {
    const allLocked = SCENES.map((s) => ({ ...s, locked: true }));
    const decision = decideFit(allLocked, fit);
    expect(decision).toMatchObject({ action: 'stuck', needWords: 81 });
    expect((decision as { reason: string }).reason).toMatch(/6 of 6 scenes are locked/);
    const full = report([30, 45, 45, 45, 30, 30], 130); // nothing can grow
    expect(decideFit(SCENES, full)).toMatchObject({ action: 'stuck' });
  });
});

describe('decideFit: measurements', () => {
  it('uses the median speaking rate of the scenes, then of the voices, then the explainer default', () => {
    const base = report([40, 45, 44, 43, 38, 30], 70);
    const fast = { ...base, scenes: base.scenes.map((s) => ({ ...s, voiceSeconds: s.words / 4 })) };
    const slow = decideFit(SCENES, base);
    const quick = decideFit(SCENES, fast);
    // the faster the voice, the more words a second of length is worth
    expect(slow.action === 'rewrite' && quick.action === 'rewrite' && Math.abs(quick.needWords) > Math.abs(slow.needWords)).toBe(true);

    const noScenes = { ...base, scenes: base.scenes.map((s) => ({ ...s, voiceSeconds: 0 })) };
    const byVoice = decideFit(SCENES, { ...noScenes, wpsByVoice: { a: 2, b: 4, c: 3 } });
    expect(byVoice).toMatchObject({ action: 'rewrite', needWords: Math.round((70 - 100) * 3 * 0.85) });
    const byDefault = decideFit(SCENES, { ...noScenes, wpsByVoice: {} });
    expect(byDefault).toMatchObject({ action: 'rewrite', needWords: Math.round((70 - 100) * (140 / 60) * 0.85) });
  });

  it('ignores report scenes the storyboard does not have', () => {
    const fit = report([40, 45, 44, 43, 38, 30], 70);
    const decision = decideFit(SCENES.slice(0, 2), fit);
    expect(decision.action).toBe('rewrite');
    if (decision.action === 'rewrite') expect(decision.edits.every((e) => e.index < 2)).toBe(true);
  });
});
