import type { CaptionCue, ResolvedTimeline } from '@ideareel/contracts';

// A tiny hand-built ResolvedTimeline: the default props of the Studio compositions (so Studio always opens on something real) and a
// fixture for renderer tests. Real timelines come from @ideareel/compiler. 240 frames = a 100-frame title scene, a 10-frame fade,
// and a 150-frame bullets scene (100 + 150 - 10).
export function sampleTimeline(): ResolvedTimeline {
  const words = [
    { i: 0, line: 's1.1.1', text: 'Ideas', from: 12, to: 24 },
    { i: 1, line: 's1.1.1', text: 'become', from: 24, to: 38 },
    { i: 2, line: 's1.1.1', text: 'videos.', from: 38, to: 60 },
    { i: 3, line: 's2.1.1', text: 'Write', from: 112, to: 124 },
    { i: 4, line: 's2.1.1', text: 'the', from: 124, to: 132 },
    { i: 5, line: 's2.1.1', text: 'idea,', from: 132, to: 150 },
    { i: 6, line: 's2.1.1', text: 'pick', from: 150, to: 164 },
    { i: 7, line: 's2.1.1', text: 'a', from: 164, to: 170 },
    { i: 8, line: 's2.1.1', text: 'length,', from: 170, to: 190 },
    { i: 9, line: 's2.1.1', text: 'get', from: 190, to: 200 },
    { i: 10, line: 's2.1.1', text: 'a', from: 200, to: 206 },
    { i: 11, line: 's2.1.1', text: 'video.', from: 206, to: 226 },
  ];
  const cues: CaptionCue[] = [
    { n: 1, from: 10, to: 66, lines: ['Ideas become videos.'], w: [0, 2], cast: 'narr' },
    { n: 2, from: 110, to: 232, lines: ['Write the idea, pick a length,', 'get a video.'], w: [3, 11], cast: 'narr' },
  ];
  return {
    schema: 'ideareel.timeline/1',
    key: 'sample',
    seed: 'sample',
    fps: 30,
    sr: 48000,
    totalFrames: 240,
    meta: { title: 'Sample', palette: 'pal.paper', musicMood: 'calm' },
    cast: [{ id: 'narr', name: 'Narrator', char: 'none', variant: 'default', role: 'narrator' }],
    scenes: [
      {
        id: 's1',
        from: 0,
        frames: 100,
        bg: 'bg.paper',
        shots: [
          {
            id: 's1.1',
            from: 0,
            frames: 100,
            contentFrom: 12,
            contentTo: 60,
            template: 'tpl.title',
            text: { title: 'Hello, ideareel', subtitle: 'A sample timeline for the Studio' },
            data: {},
            actors: [],
            props: [],
            camera: { move: 'cam.hold', focus: 'full' },
            lines: [{ id: 's1.1.1', cast: 'narr', text: 'Ideas become videos.', from: 12, to: 60, words: words.slice(0, 3).map((w) => ({ i: w.i, text: w.text, from: w.from, to: w.to })) }],
            beats: [{ frame: 34, act: 'reveal', target: 'subtitle', src: 'word' }],
          },
        ],
      },
      {
        id: 's2',
        from: 90,
        frames: 150,
        bg: 'bg.grid',
        transitionIn: { id: 'tr.fade', frames: 10 },
        shots: [
          {
            id: 's2.1',
            from: 90,
            frames: 150,
            contentFrom: 112,
            contentTo: 226,
            template: 'tpl.bullets',
            text: { title: 'Three simple steps', item1: 'Write the idea', item2: 'Pick a length', item3: 'Get a video' },
            data: { icons: { item1: 'icon.lucide.lightbulb', item2: 'icon.lucide.clock', item3: 'icon.lucide.rocket' } },
            actors: [],
            props: [],
            camera: { move: 'cam.drift', focus: 'full' },
            lines: [
              {
                id: 's2.1.1',
                cast: 'narr',
                text: 'Write the idea, pick a length, get a video.',
                from: 112,
                to: 226,
                words: words.slice(3).map((w) => ({ i: w.i - 3, text: w.text, from: w.from, to: w.to })),
              },
            ],
            beats: [
              { frame: 124, act: 'reveal', target: 'item1', src: 'word' },
              { frame: 160, act: 'reveal', target: 'item2', src: 'word' },
              { frame: 198, act: 'reveal', target: 'item3', src: 'word' },
              { frame: 206, act: 'emphasize', target: 'item3', style: 'pulse', src: 'word' },
            ],
          },
        ],
      },
    ],
    visemes: {},
    captions: { words, cues: { landscape: cues, portrait: cues } },
    audio: { totalSamples: 240 * 1600, narration: [], music: [], duck: [[0, 0], [240, 0]], sfx: [], master: { lufs: -14, tp: -1.5 } },
    fit: { targetS: 8, actualS: 8, devPct: 0, status: 'ok', scenes: [], wpsByVoice: {} },
    diagnostics: [],
  };
}
