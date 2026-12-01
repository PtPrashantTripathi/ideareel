import { describe, expect, it } from 'vitest';
import { calibrationFromFit, parseAsk, wordBudget, type Brief } from '../../src/core/index.ts';

// Algorithm A (parseAsk) and B (wordBudget) of docs/design/01-planner-storyboard.md.

const idea = 'how a bill becomes law';
const parse = (ask: string, extra: { seconds?: number; style?: Brief['style'] } = {}): Brief => parseAsk({ idea, ask, ...extra });

describe('parseAsk: duration', () => {
  // [ask, expected seconds, source, clamped]
  const table: [string, number, Brief['durationSource'], boolean][] = [
    // single values
    ['2 min', 120, 'explicit', false],
    ['2 mins', 120, 'explicit', false],
    ['2 minutes', 120, 'explicit', false],
    ['90 seconds', 90, 'explicit', false],
    ['90 secs', 90, 'explicit', false],
    ['90 sec', 90, 'explicit', false],
    ['about 80 seconds', 80, 'explicit', false],
    ['around 75 sec', 75, 'explicit', false],
    ['under 2 minutes', 120, 'explicit', false],
    ['90-second video', 90, 'explicit', false],
    ['a 2-minute explainer', 120, 'explicit', false],
    ['1.5 minutes', 90, 'explicit', false],
    ['2.5 min', 150, 'explicit', false],
    ['2m', 120, 'explicit', false],
    ['90s', 90, 'explicit', false],
    ['3 MINUTES', 180, 'explicit', false],
    ['Make it 2 Minutes long', 120, 'explicit', false],
    // clock
    ['1:30', 90, 'explicit', false],
    ['2:00', 120, 'explicit', false],
    ['3:30', 180, 'explicit', true],
    ['0:45', 60, 'explicit', true],
    // compound
    ['a minute and a half', 90, 'explicit', false],
    ['one and a half minutes', 90, 'explicit', false],
    ['two and a half minutes', 150, 'explicit', false],
    ['2 minutes and a half', 150, 'explicit', false],
    ['1 min 30', 90, 'explicit', false],
    ['1 minute 30 seconds', 90, 'explicit', false],
    ['1 minute and 30 seconds', 90, 'explicit', false],
    ['1m30s', 90, 'explicit', false],
    // ranges take the midpoint
    ['1-3 minutes', 120, 'explicit', false],
    ['1 to 2 minutes', 90, 'explicit', false],
    ['60 to 90 seconds', 75, 'explicit', false],
    ['30 seconds to 2 minutes', 75, 'explicit', false],
    ['two or three minutes', 150, 'explicit', false],
    ['one to two minutes', 90, 'explicit', false],
    // number words
    ['a couple of minutes', 120, 'explicit', false],
    ['a few minutes', 180, 'explicit', false],
    ['three minutes', 180, 'explicit', false],
    ['ninety seconds', 90, 'explicit', false],
    ['sixty seconds', 60, 'explicit', false],
    ['a minute', 60, 'explicit', false],
    ['two minutes', 120, 'explicit', false],
    // out of range: clamped to 60-180 and flagged
    ['10 minutes', 180, 'explicit', true],
    ['30 seconds', 60, 'explicit', true],
    ['half a minute', 60, 'explicit', true],
    ['an hour', 180, 'explicit', true],
    ['5 seconds', 60, 'explicit', true],
    ['2 hours', 180, 'explicit', true],
    // keywords
    ['quick', 60, 'keyword', false],
    ['make it short', 60, 'keyword', false],
    ['a brief intro', 60, 'keyword', false],
    ['snappy and bite-sized', 60, 'keyword', false],
    ['tl;dr', 60, 'keyword', false],
    ['deep dive', 180, 'keyword', false],
    ['an in-depth look', 180, 'keyword', false],
    ['detailed', 180, 'keyword', false],
    ['thorough and comprehensive', 180, 'keyword', false],
    ['a long one', 180, 'keyword', false],
    ['quick deep dive', 60, 'keyword', false],
    ['deep dive, quick', 180, 'keyword', false],
    // numbers beat keywords
    ['a quick 2 minute video', 120, 'explicit', false],
    ['short, 3 minutes', 180, 'explicit', false],
    // no hint at all
    ['', 90, 'default', false],
    ['no hint here', 90, 'default', false],
    ['make it funny', 90, 'default', false],
    ['wait a second', 90, 'default', false],
    ['not too long', 90, 'default', false],
    ['for 3 characters', 90, 'default', false],
    // rounding to 5 s
    ['63 seconds', 65, 'explicit', false],
    ['58 seconds', 60, 'explicit', false],
    ['92 seconds', 90, 'explicit', false],
    ['1:33', 95, 'explicit', false],
  ];
  it.each(table)('"%s" -> %i s (%s, clamped %s)', (ask, seconds, source, clamped) => {
    const brief = parse(ask);
    expect(brief.targetSeconds).toBe(seconds);
    expect(brief.durationSource).toBe(source);
    expect(brief.clamped).toBe(clamped);
    expect(brief.targetSeconds % 5).toBe(0);
    expect(brief.targetSeconds).toBeGreaterThanOrEqual(60);
    expect(brief.targetSeconds).toBeLessThanOrEqual(180);
  });

  it('the table has more than fifty phrases', () => {
    expect(table.length).toBeGreaterThan(50);
  });

  it('a flag beats anything in the ask', () => {
    const brief = parse('quick, 2 minutes', { seconds: 150 });
    expect([brief.targetSeconds, brief.durationSource, brief.clamped]).toEqual([150, 'flag', false]);
    expect(parse('', { seconds: 20 })).toMatchObject({ targetSeconds: 60, durationSource: 'flag', clamped: true });
    expect(parse('', { seconds: 400 })).toMatchObject({ targetSeconds: 180, durationSource: 'flag', clamped: true });
  });

  it('rejects a flag that is not a positive number', () => {
    for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => parse('', { seconds: bad })).toThrow(/seconds must be a positive number/);
  });

  it('reads a length from the idea when the ask has none, but only with spelled-out units', () => {
    expect(parseAsk({ idea: 'explain DNS in 2 minutes' })).toMatchObject({ targetSeconds: 120, durationSource: 'explicit' });
    expect(parseAsk({ idea: 'a 90 second tour of the immune system' })).toMatchObject({ targetSeconds: 90 });
    // "5 m" in a topic is a measurement, "quick" in a title is part of the title
    expect(parseAsk({ idea: 'building a 5 m tall bridge' })).toMatchObject({ targetSeconds: 90, durationSource: 'default' });
    expect(parseAsk({ idea: 'a quick history of the world' })).toMatchObject({ targetSeconds: 90, durationSource: 'default' });
    expect(parseAsk({ idea: 'the 3:30 train', ask: '' })).toMatchObject({ durationSource: 'default' });
  });

  it('the ask wins over the idea', () => {
    expect(parseAsk({ idea: 'explain DNS in 2 minutes', ask: '60 seconds' }).targetSeconds).toBe(60);
  });

  it('keeps the idea and the ask as given (trimmed)', () => {
    expect(parseAsk({ idea: '  how vaccines work ', ask: ' 90 seconds ' })).toMatchObject({ idea: 'how vaccines work', ask: '90 seconds' });
  });
});

describe('parseAsk: style, tone and profile', () => {
  const styles: [string, string, Brief['style'], Brief['styleSource']][] = [
    ['a funny skit about pineapple pizza', '', 'cartoon', 'parsed'],
    ['two friends argue about pizza', '', 'cartoon', 'parsed'],
    ['a debate on tabs versus spaces', '', 'cartoon', 'parsed'],
    ['a conversation between a cat and a dog', '', 'cartoon', 'parsed'],
    ['a short story about a robot', '', 'cartoon', 'parsed'],
    ['dialogue between two scientists', '', 'cartoon', 'parsed'],
    ['a cartoon about recycling', '', 'cartoon', 'parsed'],
    ['sketch comedy about meetings', '', 'cartoon', 'parsed'],
    ['how does a vaccine work', '', 'explainer', 'parsed'],
    ['how to bake bread', '', 'explainer', 'parsed'],
    ['how vaccines work', '', 'explainer', 'default'],
    ['explain recursion', '', 'explainer', 'parsed'],
    ['why is the sky blue', '', 'explainer', 'parsed'],
    ['what is a mortgage', '', 'explainer', 'parsed'],
    ['a beginner tutorial on git', '', 'explainer', 'parsed'],
    ['an overview of the Roman Empire', '', 'explainer', 'parsed'],
    ['the story of jazz', '', 'cartoon', 'parsed'],
    ['history of jazz', '', 'explainer', 'parsed'],
    ['the immune system', '', 'explainer', 'default'],
    // cartoon wins on conflict
    ['explain recursion as a skit', '', 'cartoon', 'parsed'],
    // "between X and Y" alone is an explainer topic
    ['the difference between RAM and storage', '', 'explainer', 'default'],
    // words that only look like keywords
    ['the history of storyboards', '', 'explainer', 'parsed'],
    ['', 'argue', 'cartoon', 'parsed'],
  ];
  it.each(styles)('"%s" + "%s" -> %s (%s)', (ideaText, ask, style, source) => {
    expect(parseAsk({ idea: ideaText, ask })).toMatchObject({ style, styleSource: source });
  });

  it('a style flag wins', () => {
    expect(parseAsk({ idea: 'a skit about cats', style: 'explainer' })).toMatchObject({ style: 'explainer', styleSource: 'flag' });
    expect(parseAsk({ idea: 'how vaccines work', style: 'mixed' })).toMatchObject({ style: 'mixed', styleSource: 'flag' });
  });

  const tones: [string, Brief['tone']][] = [
    ['make it funny', 'funny'],
    ['silly and fun', 'funny'],
    ['a humorous take', 'funny'],
    ['comedic', 'funny'],
    ['serious tone', 'serious'],
    ['formal', 'serious'],
    ['professional', 'serious'],
    ['for kids', 'simple'],
    ['eli5', 'simple'],
    ['keep it simple', 'simple'],
    ['like I am five', 'neutral'],
    ["like I'm five", 'simple'],
    ['funny but simple', 'funny'],
    ['', 'neutral'],
  ];
  it.each(tones)('tone of "%s" is %s', (ask, tone) => {
    expect(parse(ask).tone).toBe(tone);
  });

  it('picks the profile: cartoon for cartoons, technical for deep dives, explainer otherwise', () => {
    expect(parse('a funny skit').budget.profile).toBe('cartoon');
    expect(parse('technical deep dive').budget.profile).toBe('technical');
    expect(parse('in-depth').budget.profile).toBe('technical');
    expect(parse('2 minutes').budget.profile).toBe('explainer');
    expect(parseAsk({ idea: 'a skit about a deep dive' }).budget.profile).toBe('cartoon');
  });
});

describe('wordBudget', () => {
  it('reproduces the design examples for the explainer profile', () => {
    const rows = [
      [60, 6, 116],
      [90, 9, 178],
      [120, 12, 240],
      [180, 18, 365],
    ] as const;
    for (const [seconds, scenes, words] of rows) {
      const budget = wordBudget({ targetSeconds: seconds, style: 'explainer' });
      expect([budget.sceneCount, budget.words, budget.wpm, budget.profile]).toEqual([scenes, words, 140, 'explainer']);
    }
  });

  it('reproduces the cartoon example (90 s -> about 167 words)', () => {
    const budget = wordBudget({ targetSeconds: 90, style: 'cartoon' });
    expect([budget.profile, budget.wpm, budget.sceneCount, budget.lineCount, budget.words]).toEqual(['cartoon', 150, 9, 36, 167]);
  });

  it('uses 125 words per minute for the technical profile', () => {
    const budget = wordBudget({ targetSeconds: 90, style: 'explainer', profile: 'technical' });
    expect(budget.wpm).toBe(125);
    expect(budget.words).toBe(Math.round((76.3 * 125) / 60));
  });

  it('clamps the scene count to 6-18', () => {
    expect(wordBudget({ targetSeconds: 40, style: 'explainer' }).sceneCount).toBe(6);
    expect(wordBudget({ targetSeconds: 400, style: 'explainer' }).sceneCount).toBe(18);
    expect(wordBudget({ targetSeconds: 65, style: 'explainer' }).sceneCount).toBe(7);
  });

  it('splits the words over the scenes: hook 25, outro 20, the rest even, summing to the total', () => {
    for (const seconds of [60, 75, 90, 105, 120, 150, 180]) {
      const b = wordBudget({ targetSeconds: seconds, style: 'explainer' });
      expect(b.perScene).toHaveLength(b.sceneCount);
      expect(b.perScene.reduce((a, c) => a + c, 0)).toBe(b.words);
      expect(b.perScene[0]).toBe(25);
      expect(b.perScene.at(-1)).toBe(20);
      const middle = b.perScene.slice(1, -1);
      expect(Math.max(...middle) - Math.min(...middle)).toBeLessThanOrEqual(1);
      for (const w of b.perScene) expect(w).toBeGreaterThanOrEqual(12);
    }
    expect(wordBudget({ targetSeconds: 60, style: 'explainer' }).perScene).toEqual([25, 18, 18, 18, 17, 20]);
  });

  it('falls back to an even split when a slow voice leaves the middle scenes under 12 words', () => {
    const b = wordBudget({ targetSeconds: 60, style: 'explainer' }, { wpsByVoice: { slow: 1.6 } });
    expect(b.wpm).toBe(96);
    expect(b.words).toBe(80);
    expect(b.perScene.reduce((a, c) => a + c, 0)).toBe(b.words);
    expect(Math.max(...b.perScene) - Math.min(...b.perScene)).toBeLessThanOrEqual(1);
  });

  it('replaces the profile pace with the median measured pace (words per second x 60)', () => {
    const calibrated = wordBudget({ targetSeconds: 90, style: 'explainer' }, { wpsByVoice: { a: 2.5, b: 3, c: 4 } });
    expect(calibrated.wpm).toBe(180);
    expect(calibrated.words).toBe(Math.round((76.3 * 180) / 60));
    expect(wordBudget({ targetSeconds: 90, style: 'explainer' }, { wpsByVoice: { a: 2, b: 3 } }).wpm).toBe(150);
  });

  it('ignores unusable measurements and clamps absurd ones', () => {
    expect(wordBudget({ targetSeconds: 90, style: 'explainer' }, { wpsByVoice: { a: 0, b: Number.NaN, c: -1 } }).wpm).toBe(140);
    expect(wordBudget({ targetSeconds: 90, style: 'explainer' }, { wpsByVoice: {} }).wpm).toBe(140);
    expect(wordBudget({ targetSeconds: 90, style: 'explainer' }, { wpsByVoice: { a: 0.2 } }).wpm).toBe(90);
    expect(wordBudget({ targetSeconds: 90, style: 'explainer' }, { wpsByVoice: { a: 9 } }).wpm).toBe(220);
  });

  it('tone does not change the numbers', () => {
    expect(wordBudget({ targetSeconds: 90, style: 'explainer', tone: 'funny' })).toEqual(wordBudget({ targetSeconds: 90, style: 'explainer' }));
  });

  it('the cartoon brief of the grandfather-paradox idea uses the cartoon profile (fewer words per second of video: four short lines per scene)', () => {
    const brief = parseAsk({ idea: 'two friends, Alex and Sam, argue whether the grandfather paradox is real', ask: 'about 75 seconds' });
    expect(brief).toMatchObject({ style: 'cartoon', styleSource: 'parsed', targetSeconds: 75 });
    expect(brief.budget).toMatchObject({ profile: 'cartoon', wpm: 150, sceneCount: 8, lineCount: 32, words: 135 });
    const explainer = parseAsk({ idea: 'how the grandfather paradox works', ask: 'about 75 seconds' });
    expect(explainer.budget).toMatchObject({ profile: 'explainer', wpm: 140, lineCount: 19 });
    expect(brief.budget.words / brief.budget.wpm).toBeLessThan(explainer.budget.words / explainer.budget.wpm); // more pauses between lines leave less time for words
  });

  it('parseAsk threads the calibration into the brief', () => {
    expect(parseAsk({ idea, ask: '90 seconds' }, { wpsByVoice: { v: 3 } }).budget).toMatchObject({ wpm: 180, words: 229 });
  });
});

describe('calibrationFromFit', () => {
  const fit = { targetS: 90, actualS: 88, devPct: -2.2, status: 'ok' as const, scenes: [], wpsByVoice: { 'voice.a': 2.8, 'voice.b': 3.1, 'voice.zero': 0 } };
  const cast = (voice: string) => [{ id: 'narr', name: 'N', role: 'narrator' as const, char: 'none', variant: 'default', voice }];

  it('keeps the voices of the cast', () => {
    expect(calibrationFromFit(fit, cast('voice.a'))).toEqual({ wpsByVoice: { 'voice.a': 2.8 } });
  });

  it('keeps every positive measurement when none of the cast voices was measured', () => {
    expect(calibrationFromFit(fit, cast('voice.new'))).toEqual({ wpsByVoice: { 'voice.a': 2.8, 'voice.b': 3.1 } });
  });

  it('is empty when nothing was measured', () => {
    expect(calibrationFromFit({ ...fit, wpsByVoice: {} }, cast('voice.a'))).toEqual({ wpsByVoice: {} });
  });
});
