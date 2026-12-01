import { describe, expect, it } from 'vitest';
import { hashOf } from '@ideareel/contracts/node';
import { autofixScene, parseAsk, parseSceneJson, validateSceneBody, type SceneContext, type ScriptWire } from '../../src/core/index.ts';
import { cacheLayoutProblems } from '../../src/llm/request.ts';
import {
  FEW_SHOTS,
  PROMPT_VERSION,
  SCRIPT_SYSTEM_RULES,
  STAGE_SYSTEM_RULES,
  buildRunContext,
  buildSceneTask,
  buildScriptFixTask,
  buildScriptTask,
  renderFewShots,
  scriptSystemBlocks,
  stageSystemBlocks,
  type SceneFacts,
} from '../../src/prompts/index.ts';
import { realCatalog, sampleRequest } from '../helpers.ts';

const brief = parseAsk({ idea: 'how a bill becomes law', ask: 'about 90 seconds, keep it simple', seconds: 90 });

const script: ScriptWire = {
  title: 'How a Bill Becomes Law',
  logline: 'From a spark of an idea to the statute books.',
  style: 'explainer',
  music_mood: 'calm',
  palette: 'pal.paper',
  cast: [{ id: 'narr', name: 'Narrator', role: 'narrator', char: 'none', variant: 'default', voice: 'voice.narrator_f' }],
  scenes: [
    {
      kind: 'hook',
      takeaway: 'Every law starts as an idea.',
      bg: 'bg.paper',
      energy: 'mid',
      lead_template: 'tpl.title',
      transition_in: 'tr.cut',
      word_target: 25,
      visual_idea: 'A title card.',
      lines: [
        { speaker: 'narr', text: 'Every law you live under started as an idea.', pause_after_ms: 500 },
        { speaker: 'narr', text: 'Here is the journey it takes, "step by step".', pause_after_ms: 250 },
      ],
    },
    {
      kind: 'explain',
      takeaway: 'A bill is sponsored.',
      bg: 'bg.grid',
      energy: 'low',
      lead_template: 'tpl.bullets',
      transition_in: 'tr.fade',
      word_target: 20,
      visual_idea: 'Three points.',
      lines: [
        { speaker: 'narr', text: 'A member of Congress sponsors it.', pause_after_ms: 250 },
        { speaker: 'narr', text: 'Then it gets a number.', pause_after_ms: 800 },
      ],
    },
  ],
};

const facts = (index: number, over: Partial<SceneFacts> = {}): SceneFacts => ({
  sceneId: `s${index + 1}`,
  total: script.scenes.length,
  scene: script.scenes[index] as SceneFacts['scene'],
  prevLastTemplate: index === 0 ? null : 'tpl.title',
  nextLeadTemplate: index === 1 ? null : 'tpl.bullets',
  ...over,
});

describe('system rules', () => {
  it('state the numbers the validators enforce (they are interpolated from the same constants)', () => {
    expect(STAGE_SYSTEM_RULES).toMatch(/12-45 spoken words/);
    expect(STAGE_SYSTEM_RULES).toMatch(/2-4 lines/);
    expect(STAGE_SYSTEM_RULES).toMatch(/at most 15 words \(dialogue lines at most 20\)/);
    expect(STAGE_SYSTEM_RULES).toMatch(/within 8% of WORD_BUDGET and each scene within 20%/);
    expect(STAGE_SYSTEM_RULES).toMatch(/pause_after_ms is one of 0, 250, 500, 800, 1200/);
    expect(STAGE_SYSTEM_RULES).toMatch(/hold_ms is one of 0, 1000, 2000, 3000/);
  });

  it('tell the script stage how to cast a cartoon and the staging stage how to put characters on stage', () => {
    for (const rules of [SCRIPT_SYSTEM_RULES, STAGE_SYSTEM_RULES]) {
      expect(rules).toMatch(/A cartoon or mixed video has two actors, each with a different catalog character, a variant and a different voice, plus a voice-only narrator/);
    }
    expect(SCRIPT_SYSTEM_RULES).toMatch(/Scenes of kind dialogue lead with the two-actor template; an explainer may use the host template with a narrator character/);
    expect(STAGE_SYSTEM_RULES).toMatch(/lists its actors, each once: who .* slot, pose, expr and facing "auto"/);
    expect(STAGE_SYSTEM_RULES).toMatch(/the other actor reacts with an expr or pose beat/);
    expect(STAGE_SYSTEM_RULES).toMatch(/include a reaction shot now and then/);
  });

  it('tell the model not to add reasoning or double-check, and never ask for either', () => {
    for (const rules of [SCRIPT_SYSTEM_RULES, STAGE_SYSTEM_RULES]) {
      expect(rules).toMatch(/Do not add reasoning, rationale, notes or self-checks anywhere in the answer, and do not re-verify your work/);
      expect(rules).not.toMatch(/double-check|think step by step|explain your reasoning|chain of thought|rationale field/i);
    }
  });

  it('describe each stage only once: the script rules do not carry the staging rules and vice versa', () => {
    expect(SCRIPT_SYSTEM_RULES).toMatch(/SCRIPT TASK/);
    expect(SCRIPT_SYSTEM_RULES).not.toMatch(/STAGING RULES/);
    expect(STAGE_SYSTEM_RULES).toMatch(/STAGING RULES/);
    expect(STAGE_SYSTEM_RULES).not.toMatch(/SCRIPT TASK/);
  });

  it('contain nothing that varies between runs: no dates, no ids, no catalog counts', () => {
    for (const rules of [SCRIPT_SYSTEM_RULES, STAGE_SYSTEM_RULES, renderFewShots()]) {
      expect(rules).not.toMatch(/20\d\d-\d\d-\d\d|T\d\d:\d\d|[0-9a-f]{16}/);
    }
  });

  it('are pinned: a change must come with a PROMPT_VERSION bump and a new pin here', () => {
    // When this fails you changed the frozen prompt text (or the few-shots, or a validator constant the rules print).
    // 1. bump PROMPT_VERSION in src/prompts/version.ts (every replay-cache key changes with it); 2. paste the new hash below.
    expect(PROMPT_VERSION).toBe('ideareel-planner/3');
    expect(hashOf({ script: SCRIPT_SYSTEM_RULES, stage: STAGE_SYSTEM_RULES, fewShots: renderFewShots() })).toBe('82cea5728b87471b1426e81f9c08aa540a2ddd93254018a295c46e1db8943d76');
  });

  it('are short enough to be a cheap cached prefix (about 1.5K tokens of rules, 3K with the examples)', () => {
    expect(SCRIPT_SYSTEM_RULES.length / 3.2).toBeLessThan(2500);
    expect((STAGE_SYSTEM_RULES.length + renderFewShots().length) / 3.2).toBeLessThan(4000);
  });
});

describe('system blocks', () => {
  const { schemas } = realCatalog();

  it('cache the rules and the digest for an hour, in that order', () => {
    const script = scriptSystemBlocks(schemas);
    const stage = stageSystemBlocks(schemas);
    expect(script.map((b) => b.cache)).toEqual(['1h', '1h']);
    expect(stage.map((b) => b.cache)).toEqual(['1h', '1h']);
    expect(script[0]?.text).toBe(SCRIPT_SYSTEM_RULES);
    expect(script[1]?.text).toBe(schemas.digest.light);
    expect(stage[0]?.text).toBe(`${STAGE_SYSTEM_RULES}\n\n${renderFewShots()}`);
    expect(stage[1]?.text).toBe(schemas.digest.full);
  });

  it('are byte-identical when built twice', () => {
    expect(JSON.stringify(stageSystemBlocks(schemas))).toBe(JSON.stringify(stageSystemBlocks(realCatalog().schemas)));
  });

  it('make a request that follows the API cache rules together with a 5 minute run context', () => {
    const request = sampleRequest({
      system: stageSystemBlocks(schemas),
      user: [
        { text: buildRunContext(brief, script), cache: '5m' },
        { text: buildSceneTask(facts(0), { mode: 'STAGE' }), cache: null },
      ],
    });
    expect(cacheLayoutProblems(request)).toEqual([]);
  });
});

describe('few-shot examples', () => {
  const { schemas, view } = realCatalog();

  it('are three, rendered with the real scene_task format and the answer JSON', () => {
    expect(FEW_SHOTS).toHaveLength(3);
    const text = renderFewShots();
    expect(text).toMatch(/^EXAMPLES of staged scenes/);
    expect(text).toContain('EXAMPLE 1:');
    expect(text).toContain('EXAMPLE 2:');
    expect(text).toContain('EXAMPLE 3:');
    expect(text).toContain(buildSceneTask(FEW_SHOTS[0]!.facts, { mode: 'STAGE' }));
    expect(text).toContain(`Answer:\n${JSON.stringify(FEW_SHOTS[1]!.body)}`);
  });

  it.each(FEW_SHOTS.map((shot, i) => [i + 1, shot] as const))('example %i parses against the generated scene schema without findings', (_n, shot) => {
    const parsed = parseSceneJson(JSON.stringify(shot.body), schemas);
    expect(parsed.diags.filter((d) => d.level !== 'info')).toEqual([]);
    expect(parsed.value).toEqual(shot.body);
  });

  // what the model is shown as correct must pass every check the planner would apply to its own answer: catalog ids, slot limits,
  // anchors, the script lock against the example's own lines, variety against the neighbours it names
  it.each(FEW_SHOTS.map((shot, i) => [i + 1, shot] as const))('example %i passes the scene validators of the real catalog without an error or a warning', (_n, shot) => {
    const ctx: SceneContext = {
      index: Number(shot.facts.sceneId.slice(1)) - 1,
      script: shot.facts.scene,
      cast: shot.cast,
      brief,
      prevLastTemplate: shot.facts.prevLastTemplate,
      nextLeadTemplate: shot.facts.nextLeadTemplate,
    };
    expect(validateSceneBody(shot.body, ctx, view).filter((d) => d.level !== 'info')).toEqual([]);
    expect(autofixScene(shot.body, ctx, view).fixes).toEqual([]);
  });
});

describe('script task', () => {
  it('states the idea, the budget, the scene range and per-scene targets, and what is fixed about the style', () => {
    const text = buildScriptTask(brief);
    expect(text).toMatch(/^SCRIPT TASK\nIDEA: how a bill becomes law\nASK: about 90 seconds, keep it simple\n/);
    expect(text).toContain(`TARGET: 90 s | WORD_BUDGET: ${brief.budget.words} words in total at ${brief.budget.wpm} words per minute`);
    expect(text).toContain(`SCENES: aim for ${brief.budget.sceneCount} (`);
    expect(text).toContain(`s1 ${brief.budget.perScene[0]}`);
    expect(text).toMatch(/STYLE: explainer \(.*\) \| TONE: /);
    expect(text.endsWith('Write the script now.')).toBe(true);
  });

  it('marks a style the user chose as fixed and a default as a suggestion', () => {
    expect(buildScriptTask(parseAsk({ idea: 'x', style: 'cartoon' }))).toMatch(/STYLE: cartoon \(fixed: the user chose it\)/);
    expect(buildScriptTask(parseAsk({ idea: 'a funny skit about cats' }))).toMatch(/STYLE: cartoon \(fixed: it follows from the user's own words\)/);
    expect(buildScriptTask(parseAsk({ idea: 'bread' }))).toMatch(/STYLE: explainer \(default: choose "cartoon" or "mixed" only if/);
  });

  it('a re-call carries the errors and the previous script, or says the previous answer was unusable', () => {
    const withPrevious = buildScriptFixTask(brief, { attempt: 2, maxAttempts: 2, errors: '[L5_WORDS_TOTAL script] too long', previous: script });
    expect(withPrevious).toMatch(/^SCRIPT TASK \(attempt 2 of 2\): your previous answer had errors\./);
    expect(withPrevious).toContain('ERRORS:\n[L5_WORDS_TOTAL script] too long\nPREVIOUS SCRIPT (JSON):\n{"title":"How a Bill Becomes Law"');
    expect(withPrevious).toContain('SCRIPT TASK\nIDEA: how a bill becomes law');
    const without = buildScriptFixTask(brief, { attempt: 2, maxAttempts: 2, errors: '[L1_JSON] not json', previous: null });
    expect(without).toMatch(/could not be used at all/);
    expect(without).not.toContain('PREVIOUS SCRIPT');
  });
});

describe('run context', () => {
  it('lists the idea, budget, cast and every scene of the script with its lines', () => {
    const text = buildRunContext(brief, script);
    expect(text).toMatch(/^RUN CONTEXT \(read-only; the same for every scene of this video\)\nIDEA: how a bill becomes law\nASK: about 90 seconds, keep it simple\n/);
    expect(text).toContain('SCENES: 2');
    expect(text).toContain('- narr | Narrator | narrator | char none | variant default | voice.narrator_f');
    expect(text).toContain('[s1] hook | bg bg.paper | lead tpl.title | energy mid | in tr.cut | ~25 words');
    expect(text).toContain('[s2] explain | bg bg.grid | lead tpl.bullets | energy low | in tr.fade | ~20 words');
    expect(text).toContain('  L1 (narr, pause 500) "Every law you live under started as an idea."');
    // quotes inside a line are escaped, so the line stays unambiguous
    expect(text).toContain('"Here is the journey it takes, \\"step by step\\"."');
  });

  it('is deterministic and does not depend on the scene being staged', () => {
    expect(buildRunContext(brief, script)).toBe(buildRunContext(parseAsk({ idea: 'how a bill becomes law', ask: 'about 90 seconds, keep it simple', seconds: 90 }), structuredClone(script)));
    expect(buildRunContext(brief, script)).not.toMatch(/20\d\d-\d\d-\d\d|\bSTAGE\b/);
  });
});

describe('scene task', () => {
  it('STAGE gives the fixed facts, the neighbours and the lines to copy', () => {
    const text = buildSceneTask(facts(1), { mode: 'STAGE' });
    expect(text.split('\n')).toEqual([
      'STAGE s2 of 2',
      'Background (fixed): bg.grid | Energy: low | Transition into the scene (fixed): tr.fade',
      'Takeaway: A bill is sponsored.',
      'Visual idea: Three points.',
      "Planned lead template: tpl.bullets. Previous scene's last template: tpl.title. Next scene's lead template: none (last scene).",
      'Lines of the script (copy speaker, text and pause_after_ms exactly; only insert {#aN} markers):',
      'L1 (narr, pause 250) "A member of Congress sponsors it."',
      'L2 (narr, pause 800) "Then it gets a number."',
    ]);
    expect(buildSceneTask(facts(0), { mode: 'STAGE' })).toContain("Previous scene's last template: none (first scene).");
  });

  it('REWRITE shows the instruction, the current staging with its word count and the read-only neighbours', () => {
    const current = FEW_SHOTS[1]!.body;
    const text = buildSceneTask(facts(1), {
      mode: 'REWRITE',
      instruction: '  make it\nfunnier ',
      current,
      neighbours: [{ relation: 'previous', id: 's1', kind: 'hook', template: 'tpl.title', lines: script.scenes[0]!.lines }],
    });
    expect(text).toMatch(/^REWRITE s2 of 2 - instruction: "make it funnier"\n/);
    expect(text).toContain('Current staging of this scene (22 spoken words), JSON:');
    expect(text).toContain(JSON.stringify(current));
    expect(text).toContain('- previous s1 (hook, last template tpl.title):\n    L1 (narr, pause 500) "Every law');
    expect(text).toMatch(/You may rewrite the lines as the instruction says/);
  });

  it('FIX lists the errors and the current answer, or asks for a fresh staging when there is none', () => {
    const errors = '[L4_BEAT_ANCHOR_MISSING shots[0].beats[2].at] beat anchors to a7; allowed: a1, a2, a3';
    const fix = buildSceneTask(facts(1), { mode: 'FIX', attempt: 2, maxAttempts: 2, errors, current: FEW_SHOTS[1]!.body });
    expect(fix).toMatch(/^FIX s2 of 2 \(attempt 2 of 2\)\n/);
    expect(fix).toContain(`ERRORS in your last answer for this scene:\n${errors}\nYour last answer (JSON):\n${JSON.stringify(FEW_SHOTS[1]!.body)}`);
    expect(fix).toMatch(/Change only what the errors require; do not alter wording unless an error concerns it\.$/);
    const fresh = buildSceneTask(facts(1), { mode: 'FIX', attempt: 1, maxAttempts: 2, errors: '[L1_JSON] not json', current: null });
    expect(fresh).toMatch(/could not be used at all\. Stage the scene again/);
    expect(fresh).not.toContain('Your last answer (JSON)');
    expect(fresh.endsWith('Return the whole scene.')).toBe(true);
  });
});
