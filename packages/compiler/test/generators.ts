import { flattenLayout, type Beat, type Scene, type Shot, type Storyboard } from '@ideareel/contracts';
import fc from 'fast-check';
import { catalog } from './helpers.ts';

// fast-check generators for random VALID storyboards over the real catalog (title / bullets / outro templates).
// Every storyboard they make passes validateStoryboard with zero errors (checked in properties.test.ts).

const LETTERS = 'abcdefghijklmnopqrstuvwxyz'.split('');
const PAUSES = [0, 250, 500, 800, 1200] as const;
const HOLDS = [0, 1000, 2000, 3000] as const;
const STYLES = ['pulse', 'underline', 'highlight', 'shake'] as const;
const SYNCS = ['lead', 'on', 'after'] as const;
const ICONS = catalog.ids('icon');
const SFX = catalog.ids('sfx');
const CAMERAS = catalog.ids('camera');

/** 1-9 letters plus optional punctuation: a word of at most 10 characters (fits the narrowest caption line). */
const wordArb = fc.tuple(fc.array(fc.constantFrom(...LETTERS), { minLength: 1, maxLength: 9 }), fc.constantFrom('', '', '', ',', '.', '!', '?', ';')).map(([cs, p]) => cs.join('') + p);

const textArb = (maxChars: number): fc.Arbitrary<string> =>
  fc
    .array(fc.array(fc.constantFrom(...LETTERS), { minLength: 1, maxLength: 9 }).map((c) => c.join('')), { minLength: 1, maxLength: 4 })
    .map((ws) => ws.join(' ').slice(0, maxChars).trim());

const layoutArb: fc.Arbitrary<Record<string, unknown> & { template: string }> = fc.oneof(
  fc.record({ title: textArb(40), subtitle: fc.option(textArb(80), { nil: '' }) }).map((slots) => ({ template: 'tpl.title', slots, actors: [] })),
  fc
    .record({ title: textArb(40), items: fc.array(fc.record({ text: textArb(60), icon: fc.constantFrom(...ICONS) }), { minLength: 2, maxLength: 5 }) })
    .map((slots) => ({ template: 'tpl.bullets', slots, props: [] })),
  fc.record({ headline: textArb(50), sub: fc.option(textArb(60), { nil: '' }), cta: fc.option(textArb(30), { nil: '' }) }).map((slots) => ({ template: 'tpl.outro', slots })),
);

interface BeatSeed {
  at: number;
  sync: number;
  act: number;
  target: number;
  style: number;
  asset: number;
}
const beatSeedArb: fc.Arbitrary<BeatSeed> = fc.record({
  at: fc.nat(),
  sync: fc.nat(),
  act: fc.nat(),
  target: fc.nat(),
  style: fc.nat(),
  asset: fc.nat(),
});

interface ShotSpec {
  layout: Record<string, unknown> & { template: string };
  lines: { words: string[]; speaker: string; pause: (typeof PAUSES)[number] }[];
  marks: boolean[];
  hold: (typeof HOLDS)[number];
  beats: BeatSeed[];
}

const shotSpecArb: fc.Arbitrary<ShotSpec> = fc.record({
  layout: layoutArb,
  lines: fc.array(
    fc.record({ words: fc.array(wordArb, { minLength: 1, maxLength: 12 }), speaker: fc.constantFrom('narr', 'narr', 'narr', 'guest'), pause: fc.constantFrom(...PAUSES) }),
    { minLength: 0, maxLength: 4 },
  ),
  marks: fc.array(fc.boolean(), { minLength: 70, maxLength: 70 }),
  hold: fc.constantFrom(...HOLDS),
  beats: fc.array(beatSeedArb, { minLength: 0, maxLength: 6 }),
});

function buildShot(spec: ShotSpec, sceneNo: number, shotNo: number): Shot {
  const id = `s${sceneNo}.${shotNo}`;
  // markers: walk the reading-order slots (every word, plus the end of each line) and mark the ones flagged, a1..a8
  let slot = 0;
  let next = 1;
  const present: string[] = [];
  const marker = (): string => {
    const flagged = spec.marks[slot++] === true;
    if (!flagged || next > 8) return '';
    const m = `a${next++}`;
    present.push(m);
    return `{#${m}}`;
  };
  const lines = spec.lines.map((line, i) => {
    const parts = line.words.map((w) => marker() + w);
    const trailing = marker();
    return { id: `${id}.${i + 1}`, speaker: line.speaker, text: parts.join(' ') + (trailing ? ` ${trailing}` : ''), pause_after_ms: line.pause };
  });

  const template = catalog.template(spec.layout.template);
  const flat = flattenLayout(spec.layout, template).flat;
  const targets = flat.targets.filter((t) => template.beatTargets.includes(t));
  const ats = ['start', 'end', ...present];
  const beats: Beat[] = spec.beats.map((s): Beat => {
    const base = { at: ats[s.at % ats.length] as Beat['at'], sync: SYNCS[s.sync % 3] as (typeof SYNCS)[number] };
    const target = targets[s.target % targets.length] as string;
    switch (s.act % 4) {
      case 0:
        return { ...base, act: 'reveal', target };
      case 1:
        return { ...base, act: 'emphasize', target, style: STYLES[s.style % 4] as string };
      case 2:
        return { ...base, act: 'sfx', ref: SFX[s.asset % SFX.length] as string };
      default:
        return { ...base, act: 'camera', move: CAMERAS[s.asset % CAMERAS.length] as string, focus: s.target % 2 === 0 ? 'full' : target };
    }
  });
  return { id, layout: spec.layout, camera: { move: 'cam.hold', focus: 'full' }, lines, beats, hold_ms: spec.hold };
}

const sceneArb = (sceneNo: number): fc.Arbitrary<Scene> =>
  fc
    .record({
      shots: fc.array(shotSpecArb, { minLength: 1, maxLength: 3 }),
      transition: fc.constantFrom('tr.cut', 'tr.fade'),
      bg: fc.constantFrom('bg.paper', 'bg.grid'),
    })
    .map(({ shots, transition, bg }) => ({
      id: `s${sceneNo}`,
      kind: 'explain' as const,
      takeaway: 'random scene',
      bg,
      energy: 'mid' as const,
      transition_in: sceneNo === 1 ? 'tr.cut' : transition,
      hint: { words: 0, seconds: 0 },
      locked: false,
      hash: '',
      shots: shots.map((s, i) => buildShot(s, sceneNo, i + 1)),
    }));

export const storyboardArb: fc.Arbitrary<Storyboard> = fc
  .record({ sceneCount: fc.integer({ min: 1, max: 4 }), target: fc.integer({ min: 20, max: 150 }) })
  .chain(({ sceneCount, target }) =>
    fc.tuple(...Array.from({ length: sceneCount }, (_, i) => sceneArb(i + 1))).map(
      (scenes): Storyboard => ({
        schema: 'ideareel.storyboard/1',
        meta: {
          title: 'Random',
          logline: 'generated',
          style: 'explainer',
          music_mood: 'calm',
          palette: 'pal.paper',
          idea: 'random',
          ask: 'random',
          target_seconds: target,
          provenance: { promptVersion: 'test', model: 'none', effort: 'none', catalogHash: 'test', schemaHash: 'none', costUsd: 0, createdAt: '2026-11-30T00:00:00Z' },
        },
        cast: [
          { id: 'narr', name: 'Narrator', role: 'narrator', char: 'none', variant: 'default', voice: 'voice.narrator_f' },
          { id: 'guest', name: 'Guest', role: 'actor', char: 'none', variant: 'default', voice: 'voice.narrator_m' },
        ],
        scenes,
      }),
    ),
  );

/** Per-storyboard audio measurement variety: loudness, peak and leading silence in the fake facts. */
export const factsOptionsArb = fc
  .record({ rmsDb: fc.double({ min: -40, max: -8, noNaN: true }), headroom: fc.double({ min: 1, max: 12, noNaN: true }), leadSamples: fc.integer({ min: 0, max: 4000 }) })
  .map(({ rmsDb, headroom, leadSamples }) => ({ rmsDb, peakDb: Math.min(0, rmsDb + headroom), leadSamples }));
