import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { CaptionCue } from '@ideareel/contracts';
import { formatTimestamp, frameToMs, toSrt, toVtt } from '../src/index.ts';

const cue = (n: number, from: number, to: number, lines: string[]): CaptionCue => ({ n, from, to, lines, w: [0, 0], cast: 'narrator' });

const CUES: CaptionCue[] = [
  cue(1, 0, 75, ['How a bill becomes law']),
  cue(2, 82, 190, ['It starts as an idea,', 'then a member writes it down.']),
  cue(3, 5400, 5401, ['R&D <costs> "money"']),
];

describe('frame to timestamp', () => {
  it('rounds to the nearest millisecond: floor((frame*1000+15)/30)', () => {
    expect([0, 1, 2, 3, 4, 5, 30, 31, 90].map(frameToMs)).toEqual([0, 33, 67, 100, 133, 167, 1000, 1033, 3000]);
  });

  it('formats HH:MM:SS with the right separator', () => {
    expect(formatTimestamp(0, ',')).toBe('00:00:00,000');
    expect(formatTimestamp(1, '.')).toBe('00:00:00.033');
    expect(formatTimestamp(30 * 61 + 2, ',')).toBe('00:01:01,067');
    expect(formatTimestamp(30 * 3600, ',')).toBe('01:00:00,000');
    expect(formatTimestamp(30 * 3600 * 100, '.')).toBe('100:00:00.000'); // hours grow past two digits
  });
});

describe('SRT', () => {
  it('matches the golden output', () => {
    expect(toSrt(CUES)).toBe(
      [
        '1',
        '00:00:00,000 --> 00:00:02,500',
        'How a bill becomes law',
        '',
        '2',
        '00:00:02,733 --> 00:00:06,333',
        'It starts as an idea,',
        'then a member writes it down.',
        '',
        '3',
        '00:03:00,000 --> 00:03:00,033',
        'R&D <costs> "money"',
        '',
      ].join('\n'),
    );
  });

  it('numbers cues by position, not by cue.n', () => {
    const out = toSrt([cue(7, 0, 30, ['a']), cue(9, 30, 60, ['b'])]);
    expect(out.startsWith('1\n')).toBe(true);
    expect(out).toContain('\n\n2\n');
  });

  it('is empty for no cues and drops empty lines and embedded newlines', () => {
    expect(toSrt([])).toBe('');
    expect(toSrt([cue(1, 0, 30, ['one\ntwo', '', '  '])])).toBe('1\n00:00:00,000 --> 00:00:01,000\none two\n');
  });
});

describe('WebVTT', () => {
  it('matches the golden output (header, dot separator, escaped markup)', () => {
    expect(toVtt(CUES)).toBe(
      [
        'WEBVTT',
        '',
        '00:00:00.000 --> 00:00:02.500',
        'How a bill becomes law',
        '',
        '00:00:02.733 --> 00:00:06.333',
        'It starts as an idea,',
        'then a member writes it down.',
        '',
        '00:03:00.000 --> 00:03:00.033',
        'R&amp;D &lt;costs&gt; "money"',
        '',
      ].join('\n'),
    );
  });

  it('is just the header for no cues', () => {
    expect(toVtt([])).toBe('WEBVTT\n\n');
  });
});

describe('caption properties', () => {
  const cues = fc
    .array(fc.tuple(fc.integer({ min: 0, max: 100_000 }), fc.integer({ min: 1, max: 600 }), fc.array(fc.stringMatching(/^[a-z ,.]{1,20}$/), { minLength: 1, maxLength: 3 })), { maxLength: 20 })
    .map((items) => items.map(([from, len, lines], i) => cue(i + 1, from, from + len, lines)));

  it('is deterministic and every cue block has a timing line with a valid arrow', () => {
    fc.assert(
      fc.property(cues, (list) => {
        expect(toSrt(list)).toBe(toSrt(list));
        const timings = toSrt(list).match(/^\d{2,}:\d{2}:\d{2},\d{3} --> \d{2,}:\d{2}:\d{2},\d{3}$/gm) ?? [];
        expect(timings).toHaveLength(list.length);
        const vtt = toVtt(list).match(/^\d{2,}:\d{2}:\d{2}\.\d{3} --> \d{2,}:\d{2}:\d{2}\.\d{3}$/gm) ?? [];
        expect(vtt).toHaveLength(list.length);
      }),
    );
  });

  it('timestamps never decrease with the frame number', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1_000_000 }), fc.integer({ min: 0, max: 1000 }), (frame, delta) => {
        expect(frameToMs(frame + delta)).toBeGreaterThanOrEqual(frameToMs(frame));
      }),
    );
  });
});
