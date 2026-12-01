import type { CatalogView } from '@ideareel/catalog';
import { validateStoryboard } from '@ideareel/contracts/validate';
import { assembleStoryboard, autofixScene, parseAsk, validateSceneBody, type Brief, type SceneBodyWire, type SceneContext, type ScriptWire, type WireLine } from '../../src/core/index.ts';
import { view } from './helpers.ts';

// A small, clean staged scene to mutate: one bullets shot, 22 words, three beats. Everything in it is valid under the real catalog.

export const cast: ScriptWire['cast'] = [
  { id: 'narr', name: 'Narrator', role: 'narrator', char: 'none', variant: 'default', voice: 'voice.narrator_f' },
  { id: 'guest', name: 'Guest', role: 'actor', char: 'none', variant: 'default', voice: 'voice.narrator_m' },
];

export const brief: Brief = parseAsk({ idea: 'how planes stay up', ask: '90 seconds' });

export function baseBody(): SceneBodyWire {
  return {
    shots: [
      {
        layout: {
          template: 'tpl.bullets',
          slots: {
            title: 'Four forces on a plane',
            items: [
              { text: 'Lift pulls it up', icon: 'icon.lucide.trending_up' },
              { text: 'Weight pulls it down', icon: 'icon.lucide.scale' },
              { text: 'Thrust pushes it forward', icon: 'icon.lucide.rocket' },
            ],
          },
        },
        camera: { move: 'cam.drift', focus: 'full' },
        lines: [
          { speaker: 'narr', text: 'Every plane fights four forces.', pause_after_ms: 250 },
          { speaker: 'narr', text: '{#a1}Lift pulls it up, {#a2}weight pulls it down, and {#a3}thrust pushes it forward.', pause_after_ms: 800 },
        ],
        beats: [
          { at: 'a1', sync: 'lead', act: 'reveal', target: 'item1' },
          { at: 'a2', sync: 'lead', act: 'reveal', target: 'item2' },
          { at: 'a3', sync: 'lead', act: 'reveal', target: 'item3' },
        ],
        hold_ms: 0,
      },
    ],
  };
}

/** The script lines of a staged body: the same words without markers (the script lock). */
export const scriptLines = (body: SceneBodyWire): WireLine[] =>
  body.shots.flatMap((shot) => shot.lines.map((l) => ({ speaker: l.speaker, text: l.text.replace(/\{#a\d\}/g, '').replace(/\s+/g, ' ').trim(), pause_after_ms: l.pause_after_ms })));

/** The context that makes `body` consistent with its script: the lock holds, the lead template is the first shot's. */
export function ctxFor(body: SceneBodyWire, overrides: Partial<SceneContext> = {}): SceneContext {
  return {
    index: 2,
    script: {
      kind: 'explain',
      takeaway: 'Four forces act on a plane.',
      bg: 'bg.paper',
      energy: 'mid',
      lead_template: body.shots[0]?.layout.template ?? 'tpl.bullets',
      transition_in: 'tr.cut',
      word_target: 20,
      visual_idea: '',
      lines: scriptLines(body),
    },
    cast,
    brief,
    prevLastTemplate: 'tpl.quote',
    nextLeadTemplate: 'tpl.callout',
    ...overrides,
  };
}

export const validate = (body: SceneBodyWire, ctx: SceneContext = ctxFor(body), v: CatalogView = view) => validateSceneBody(body, ctx, v);

/** The staged scene as the contracts' validator sees it after assembly, for differential checks. */
export function contractCodes(body: SceneBodyWire, ctx: SceneContext = ctxFor(body), v: CatalogView = view): string[] {
  const script: ScriptWire = {
    title: 'T',
    logline: 'L',
    style: 'explainer',
    music_mood: 'calm',
    palette: 'pal.paper',
    cast: ctx.cast,
    scenes: [{ ...ctx.script, lines: scriptLines(body) }],
  };
  const sb = assembleStoryboard({
    brief: ctx.brief,
    script,
    scenes: [body],
    provenance: { promptVersion: 'test', model: 'none', effort: 'none', catalogHash: 'x', schemaHash: 'y', costUsd: 0, createdAt: '2026-11-30T00:00:00Z' },
    view: v,
  });
  return validateStoryboard(sb, v)
    .diags.filter((d) => d.level === 'error')
    .map((d) => d.code);
}

export const fixed = (body: SceneBodyWire, ctx: SceneContext = ctxFor(body), v: CatalogView = view) => autofixScene(body, ctx, v);
