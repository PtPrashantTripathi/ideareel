import type { FitReport, Storyboard } from '@ideareel/contracts';
import { describe, expect, it } from 'vitest';
import { formatRepairErrors, renderAnchoredLine, renderStoryboardMarkdown, type PlannerDiag } from '../../src/core/index.ts';
import { cartoon, gallery, golden } from './helpers.ts';

// storyboard.md and the repair-prompt error list: pure text, so snapshots and exact strings are the tests.

describe('renderStoryboardMarkdown', () => {
  it('snapshot: the gallery storyboard (every template of the real catalog)', async () => {
    await expect(renderStoryboardMarkdown(gallery)).toMatchFileSnapshot('./__snapshots__/storyboard-gallery.md');
  });

  it('snapshot: the cartoon storyboard (three cast members, actors with their pose and expression, actor beats)', async () => {
    await expect(renderStoryboardMarkdown(cartoon)).toMatchFileSnapshot('./__snapshots__/storyboard-cartoon.md');
  });

  it('snapshot: the explainer golden with warnings and the duration fit', async () => {
    const diags: PlannerDiag[] = [
      { level: 'warn', code: 'L5_WORDS_SCENE', msg: 'scene has 61 words, target 40', scene: 's3', path: 'shots[0].lines' },
      { level: 'info', code: 'L1_JSON_CLEANED', msg: 'removed a code fence before parsing' },
      { level: 'warn', code: 'L5_SCENE_COUNT', msg: 'the video has 7 scenes, expected about 9' },
    ];
    const fit: FitReport = {
      targetS: 90,
      actualS: 96.4,
      devPct: 7.1,
      status: 'trim',
      scenes: golden.scenes.map((s, i) => ({ id: s.id, frames: 300 + i * 10, words: s.hint.words, voiceSeconds: 9 + i })),
      wpsByVoice: { 'voice.narrator_f': 2.93 },
    };
    await expect(renderStoryboardMarkdown(golden, { diags, fit })).toMatchFileSnapshot('./__snapshots__/storyboard-explainer-fit.md');
  });

  it('is deterministic and ends with exactly one newline', () => {
    const a = renderStoryboardMarkdown(gallery);
    expect(renderStoryboardMarkdown(structuredClone(gallery))).toBe(a);
    expect(a.endsWith('\n') && !a.endsWith('\n\n')).toBe(true);
  });

  it('shows warnings and errors on top but never infos', () => {
    const md = renderStoryboardMarkdown(gallery, { diags: [{ level: 'info', code: 'X', msg: 'quiet' }, { level: 'error', code: 'L4_BEAT_TARGET_ILLEGAL', msg: 'loud', scene: 's2', path: 'shots[0].beats[1]' }] });
    expect(md).toContain('## Warnings (1)');
    expect(md).toContain('- **error** `L4_BEAT_TARGET_ILLEGAL` s2 shots[0].beats[1]: loud');
    expect(md).not.toContain('quiet');
    expect(renderStoryboardMarkdown(gallery)).not.toContain('## Warnings');
  });

  it('escapes pipes and newlines so a slot cannot break its table row', () => {
    const sb: Storyboard = structuredClone(gallery);
    (sb.scenes[1]?.shots[0]?.layout.slots as Record<string, string>).label = 'cats | dogs\nand birds';
    const md = renderStoryboardMarkdown(sb);
    expect(md).toContain('| label | cats \\| dogs and birds |');
  });

  it('marks locked scenes and silent shots', () => {
    const sb: Storyboard = structuredClone(gallery);
    sb.scenes[0]!.locked = true;
    sb.scenes[1]!.shots[0]!.lines = [];
    sb.scenes[1]!.shots[0]!.beats = [];
    const md = renderStoryboardMarkdown(sb);
    expect(md).toMatch(/## s1: hook \(.*, locked\)/);
    expect(md).toContain('*(silent shot)*');
  });
});

describe('renderAnchoredLine', () => {
  it('writes each anchor on its word', () => {
    expect(renderAnchoredLine('The {#a1}bill goes {#a2}{#a3}now')).toBe('The **[a1 bill]** goes **[a2 a3 now]**');
  });

  it('writes an anchor after the last word as "end"', () => {
    expect(renderAnchoredLine('Done {#a1}')).toBe('Done **[a1 end]**');
  });

  it('leaves a line without markers as it is', () => {
    expect(renderAnchoredLine('Plain words only.')).toBe('Plain words only.');
  });
});

describe('formatRepairErrors', () => {
  it('writes one line per finding: severity letter, layer digit, JSON path, message, allowed ids', () => {
    const diags: PlannerDiag[] = [
      { level: 'error', code: 'L4_BEAT_ANCHOR_UNDEFINED', msg: 'undefined anchor a7', path: 'shots[1].beats[2].at', allowed: ['a1', 'a2', 'a3'] },
      { level: 'warn', code: 'L5_WORDS_SCENE', msg: 'scene is long', scene: 's3' },
      { level: 'info', code: 'L1_JSON_CLEANED', msg: 'removed a code fence before parsing' },
    ];
    expect(formatRepairErrors(diags)).toBe(
      ['[E4 shots[1].beats[2].at] undefined anchor a7; allowed: a1, a2, a3', '[W5 s3] scene is long', '[I1] removed a code fence before parsing'].join('\n'),
    );
  });

  it('is empty for no findings', () => {
    expect(formatRepairErrors([])).toBe('');
  });
});
