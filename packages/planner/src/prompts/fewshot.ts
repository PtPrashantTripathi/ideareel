import type { Cast } from '@ideareel/contracts';
import type { SceneBodyWire } from '../core/index.ts';
import { buildSceneTask, type SceneFacts } from './messages.ts';

// Three few-shot scene stagings (docs/design/01 section 6): a hook on a title card, an explainer list scene and a two-character dialogue. They sit in the cached
// system prefix after the rules, so they must not depend on the catalog beyond ids that every catalog has had from the start, and the
// text must stay byte-stable. Each one is rendered with the real scene_task builder, so the model sees the exact message format it will
// receive. test/stages/prompts.test.ts asserts that both validate against the generated schemas and validators of the real catalog:
// when a catalog change breaks an example, that test fails and the example (and PROMPT_VERSION) must be updated.
// The topic (why bread rises) is deliberately unlike the ideas people ask for, so the examples teach the format, not a subject.

export interface FewShot {
  title: string;
  facts: SceneFacts;
  /** The cast the example's speakers come from (the tests validate the example against it; the model sees the speakers in the task lines). */
  cast: Cast[];
  body: SceneBodyWire;
}

const NARRATOR: Cast = { id: 'narr', name: 'Narrator', role: 'narrator', char: 'none', variant: 'default', voice: 'voice.narrator_f' };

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
    cast: [NARRATOR],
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
    cast: [NARRATOR],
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
  {
    title: 'a two-character dialogue: both actors listed with a side, pose and expression, the speaker on stage, the listener reacting through a beat, then a silent reaction shot',
    facts: {
      sceneId: 's4',
      total: 6,
      scene: {
        kind: 'dialogue',
        takeaway: 'Two friends disagree about pineapple on pizza.',
        bg: 'bg.paper',
        energy: 'high',
        lead_template: 'tpl.dialogue_two',
        transition_in: 'tr.fade',
        word_target: 20,
        visual_idea: 'Two friends argue across the screen, then one stares in disbelief.',
        lines: [
          { speaker: 'juno', text: 'Pineapple on pizza is a crime, and I will say it twice.', pause_after_ms: 250 },
          { speaker: 'kai', text: 'A sweet and salty crime that tastes amazing.', pause_after_ms: 800 },
        ],
      },
      prevLastTemplate: 'tpl.big_number',
      nextLeadTemplate: 'tpl.quote',
    },
    cast: [
      NARRATOR,
      { id: 'juno', name: 'Juno', role: 'actor', char: 'char.juno', variant: 'default', voice: 'voice.energetic_f' },
      { id: 'kai', name: 'Kai', role: 'actor', char: 'char.kai', variant: 'default', voice: 'voice.deep_m' },
    ],
    body: {
      shots: [
        {
          layout: {
            template: 'tpl.dialogue_two',
            slots: { lower_third: 'Pizza court' },
            actors: [
              { who: 'juno', slot: 'left', pose: 'pose.talk', expr: 'expr.angry', facing: 'auto' },
              { who: 'kai', slot: 'right', pose: 'pose.idle', expr: 'expr.smug', facing: 'auto' },
            ],
            props: [],
          },
          camera: { move: 'cam.hold', focus: 'full' },
          lines: [
            { speaker: 'juno', text: 'Pineapple on pizza is a {#a1}crime, and I will say it twice.', pause_after_ms: 250 },
            { speaker: 'kai', text: 'A {#a2}sweet and salty crime that tastes amazing.', pause_after_ms: 800 },
          ],
          beats: [
            { at: 'a1', sync: 'on', act: 'emote', who: 'juno', value: 'emote.exclaim' },
            { at: 'a2', sync: 'on', act: 'expr', who: 'kai', value: 'expr.happy' },
          ],
          hold_ms: 0,
        },
        {
          layout: {
            template: 'tpl.reaction',
            slots: { label: '' },
            actors: [{ who: 'juno', slot: 'center', pose: 'pose.hips', expr: 'expr.confused', facing: 'auto' }],
            props: [],
          },
          camera: { move: 'cam.drift', focus: 'full' },
          lines: [],
          beats: [
            { at: 'start', sync: 'on', act: 'expr', who: 'juno', value: 'expr.confused' },
            { at: 'end', sync: 'after', act: 'emote', who: 'juno', value: 'emote.question' },
          ],
          hold_ms: 2000,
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
