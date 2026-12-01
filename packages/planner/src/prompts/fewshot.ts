import type { SceneBodyWire } from '../core/index.ts';
import { buildSceneTask, type SceneFacts } from './messages.ts';

// Two few-shot scene stagings (docs/design/01 section 6): a hook on a title card and an explainer list scene. They sit in the cached
// system prefix after the rules, so they must not depend on the catalog beyond ids that every catalog has had from the start, and the
// text must stay byte-stable. Each one is rendered with the real scene_task builder, so the model sees the exact message format it will
// receive. test/stages/prompts.test.ts asserts that both validate against the generated schemas and validators of the real catalog:
// when a catalog change breaks an example, that test fails and the example (and PROMPT_VERSION) must be updated.
// The topic (why bread rises) is deliberately unlike the ideas people ask for, so the examples teach the format, not a subject.

export interface FewShot {
  title: string;
  facts: SceneFacts;
  body: SceneBodyWire;
}

export const FEW_SHOTS: readonly FewShot[] = [
  {
    title: 'a hook on a title card: lines copied verbatim, markers inserted, an emphasis, a reveal and a sound effect',
    facts: {
      sceneId: 's1',
      total: 6,
      scene: {
        kind: 'hook',
        takeaway: 'Bread rises because of a tiny living helper.',
        bg: 'bg.paper',
        energy: 'mid',
        lead_template: 'tpl.title',
        transition_in: 'tr.cut',
        word_target: 21,
        visual_idea: 'A bold title card that asks the question, with a subtitle that answers it later.',
        lines: [
          { speaker: 'narr', text: 'Bread is just flour, water and yeast, so why does it puff up?', pause_after_ms: 500 },
          { speaker: 'narr', text: 'A tiny living helper hides in the dough.', pause_after_ms: 800 },
        ],
      },
      prevLastTemplate: null,
      nextLeadTemplate: 'tpl.bullets',
    },
    body: {
      shots: [
        {
          layout: { template: 'tpl.title', slots: { title: 'Why Does Bread Rise?', subtitle: 'The tiny helper in every loaf' } },
          camera: { move: 'cam.hold', focus: 'full' },
          lines: [
            { speaker: 'narr', text: '{#a1}Bread is just flour, water and yeast, so why does it puff up?', pause_after_ms: 500 },
            { speaker: 'narr', text: 'A {#a2}tiny living helper hides in the {#a3}dough.', pause_after_ms: 800 },
          ],
          beats: [
            { at: 'a1', sync: 'on', act: 'emphasize', target: 'title', style: 'pulse' },
            { at: 'a2', sync: 'lead', act: 'reveal', target: 'subtitle' },
            { at: 'a3', sync: 'on', act: 'sfx', ref: 'sfx.pop' },
          ],
          hold_ms: 0,
        },
      ],
    },
  },
  {
    title: 'an explainer list scene: three items revealed as they are spoken, each marker on the content word',
    facts: {
      sceneId: 's3',
      total: 6,
      scene: {
        kind: 'explain',
        takeaway: 'Yeast eats sugar and the gas it makes lifts the dough.',
        bg: 'bg.grid',
        energy: 'mid',
        lead_template: 'tpl.bullets',
        transition_in: 'tr.fade',
        word_target: 22,
        visual_idea: 'Three short points appear one by one, each with a simple icon.',
        lines: [
          { speaker: 'narr', text: 'Yeast is a fungus that loves sugar.', pause_after_ms: 250 },
          { speaker: 'narr', text: 'As it eats, it makes carbon dioxide gas.', pause_after_ms: 250 },
          { speaker: 'narr', text: 'The trapped bubbles lift the stretchy dough.', pause_after_ms: 800 },
        ],
      },
      prevLastTemplate: 'tpl.big_number',
      nextLeadTemplate: 'tpl.quote',
    },
    body: {
      shots: [
        {
          layout: {
            template: 'tpl.bullets',
            slots: {
              title: 'What yeast does in dough',
              items: [
                { text: 'Yeast eats sugar', icon: 'icon.lucide.zap' },
                { text: 'It makes gas bubbles', icon: 'icon.lucide.cloud' },
                { text: 'Bubbles lift the dough', icon: 'icon.lucide.trending_up' },
              ],
            },
          },
          camera: { move: 'cam.drift', focus: 'full' },
          lines: [
            { speaker: 'narr', text: 'Yeast is a fungus that loves {#a1}sugar.', pause_after_ms: 250 },
            { speaker: 'narr', text: 'As it eats, it makes carbon dioxide {#a2}gas.', pause_after_ms: 250 },
            { speaker: 'narr', text: 'The trapped bubbles {#a3}lift the stretchy dough.', pause_after_ms: 800 },
          ],
          beats: [
            { at: 'a1', sync: 'lead', act: 'reveal', target: 'item1' },
            { at: 'a2', sync: 'lead', act: 'reveal', target: 'item2' },
            { at: 'a3', sync: 'lead', act: 'reveal', target: 'item3' },
          ],
          hold_ms: 0,
        },
      ],
    },
  },
];

/** The examples as they appear at the end of the first system block. */
export function renderFewShots(shots: readonly FewShot[] = FEW_SHOTS): string {
  const blocks = shots.map((shot, i) =>
    [`EXAMPLE ${i + 1}: ${shot.title}`, 'Task:', buildSceneTask(shot.facts, { mode: 'STAGE' }), 'Answer:', JSON.stringify(shot.body)].join('\n'),
  );
  return ['EXAMPLES of staged scenes (the answer is exactly the JSON object; the task is what the user message looked like)', ...blocks].join('\n\n');
}
