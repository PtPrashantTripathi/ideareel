// L5 budgets: how many scenes, how many words in total and per scene, against the brief's word budget (algorithm B).
// Word counts are the only length control before the voice exists; after it, the fit loop measures real seconds.
import { HOOK_WORDS_MAX, SCENE_COUNT_SLACK, SCENE_WORDS, TOTAL_WORDS_TOLERANCE, WORD_TARGET_TOLERANCE } from './constants.ts';
import type { Findings } from './findings.ts';
import type { Brief } from './types.ts';
import { sceneLabel, signedPct } from './util.ts';

export interface BudgetCheck {
  out: Findings;
  brief: Brief;
  /** Spoken words of each scene, in order. */
  sceneWords: readonly number[];
  /** word_target of each scene (the script stage only). */
  targets?: readonly number[];
  /**
   * 'script': scene-level findings are errors (re-planning the script is cheap).
   * 'plan': the words are fixed by the script lock, so scene-level findings are warnings; the video total stays an error.
   */
  mode: 'script' | 'plan';
}

export function checkBudget(c: BudgetCheck): void {
  const { out, brief, sceneWords, mode } = c;
  const sceneLevel = mode === 'script' ? out.error.bind(out) : out.warn.bind(out);
  const budget = brief.budget;

  const count = sceneWords.length;
  if (Math.abs(count - budget.sceneCount) > SCENE_COUNT_SLACK) {
    sceneLevel('L5_SCENE_COUNT', `${count} scenes, but the brief asks for about ${budget.sceneCount} (${budget.sceneCount - SCENE_COUNT_SLACK}-${budget.sceneCount + SCENE_COUNT_SLACK})`, mode === 'script' ? { path: 'scenes' } : {});
  }

  const total = sceneWords.reduce((a, b) => a + b, 0);
  if (budget.words > 0) {
    const ratio = (total - budget.words) / budget.words;
    const gap = Math.abs(total - budget.words);
    const advice = `${total > budget.words ? 'cut' : 'add'} about ${gap} words`;
    if (Math.abs(ratio) > TOTAL_WORDS_TOLERANCE.error) out.error('L5_WORDS_TOTAL', `${total} spoken words, the budget is ${budget.words} (${signedPct(ratio)}): ${advice}`);
    else if (Math.abs(ratio) > TOTAL_WORDS_TOLERANCE.warn) out.warn('L5_WORDS_TOTAL', `${total} spoken words, the budget is ${budget.words} (${signedPct(ratio)}); ${advice} to land within ${TOTAL_WORDS_TOLERANCE.warn * 100}%`);
  }

  sceneWords.forEach((words, i) => {
    const path = mode === 'script' ? `scenes[${i}].lines` : undefined;
    const scene = sceneLabel(i);
    if (words < SCENE_WORDS.min) out.warn('L5_WORDS_SCENE', `${words} words is too short to carry an idea (min ${SCENE_WORDS.min})`, { scene, path });
    else if (words > SCENE_WORDS.max) sceneLevel('L5_WORDS_SCENE', `${words} words is too long for one scene (max ${SCENE_WORDS.max}); move some of it to another scene`, { scene, path });
    else if (i === 0 && words > HOOK_WORDS_MAX) out.warn('L5_WORDS_HOOK', `the hook has ${words} words (aim for at most ${HOOK_WORDS_MAX})`, { scene, path });
    const target = c.targets?.[i];
    if (target !== undefined && target > 0 && Math.abs(words - target) / target > WORD_TARGET_TOLERANCE) {
      out.warn('L5_WORD_TARGET', `${words} words against a word_target of ${target} (${signedPct((words - target) / target)})`, { scene, path });
    }
  });
}
