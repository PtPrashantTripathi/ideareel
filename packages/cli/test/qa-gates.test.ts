import { describe, expect, it } from 'vitest';
import {
  evaluateBlack,
  evaluateCaptions,
  evaluateDuration,
  evaluateFreeze,
  evaluateLoudness,
  evaluateProbe,
  evaluateSilence,
  overall,
  parseBlackdetect,
  parseEbur128,
  parseFreezedetect,
  parseSilencedetect,
  parseSrt,
  type ProbeFacts,
} from '../src/qa/gates.ts';

describe('duration gate', () => {
  it('passes inside 60-180 s and within 15% of target, warns to 25%, fails beyond or outside the hard range', () => {
    expect(evaluateDuration(90, 90).status).toBe('pass');
    expect(evaluateDuration(100, 90).status).toBe('pass'); // +11%
    expect(evaluateDuration(106, 90).status).toBe('warn'); // +18%
    expect(evaluateDuration(120, 90).status).toBe('fail'); // +33%
    expect(evaluateDuration(59, 60).status).toBe('fail');
    expect(evaluateDuration(181, 180).status).toBe('fail');
  });
});

describe('probe gates', () => {
  const good: ProbeFacts = {
    width: 1920, height: 1080, fps: 30, nbFrames: 2700, codec: 'h264', pixFmt: 'yuv420p', colorSpace: 'bt709',
    audioCodec: 'aac', audioRate: 48000, audioChannels: 2, videoDurationS: 90, audioDurationS: 90.01, faststart: true,
  };
  const expected = { width: 1920, height: 1080, totalFrames: 2700 };
  const by = (f: ProbeFacts) => Object.fromEntries(evaluateProbe(f, expected).map((r) => [r.id, r.status]));

  it('passes a correct file', () => {
    expect(Object.values(by(good)).every((s) => s === 'pass')).toBe(true);
  });

  it('fails wrong size, frame count, colour, audio format and A/V drift; warns without faststart', () => {
    expect(by({ ...good, width: 1280, height: 720 }).size).toBe('fail');
    expect(by({ ...good, nbFrames: 2699 }).frames).toBe('fail');
    expect(by({ ...good, pixFmt: 'yuvj420p', colorSpace: 'bt470bg' })['video-format']).toBe('fail');
    expect(by({ ...good, audioRate: 44100 })['audio-format']).toBe('fail');
    expect(by({ ...good, audioDurationS: 90.2 })['av-sync']).toBe('fail');
    expect(by({ ...good, faststart: false }).faststart).toBe('warn');
  });
});

describe('loudness gate', () => {
  const summary = `
  Integrated loudness:
    I:         -14.1 LUFS
    Threshold: -24.4 LUFS

  Loudness range:
    LRA:         3.2 LU

  True peak:
    Peak:       -1.7 dBFS
`;
  it('parses the ebur128 summary', () => {
    expect(parseEbur128(summary)).toEqual({ integratedLufs: -14.1, lra: 3.2, truePeakDb: -1.7 });
    expect(parseEbur128('nothing here')).toBeNull();
  });

  it('passes near -14 LUFS, warns past 0.5 LU, fails past 1.0 LU or a true peak above -1.0', () => {
    const s = (i: number, p = -1.7) => evaluateLoudness({ integratedLufs: i, truePeakDb: p, lra: 3 }).map((r) => r.status);
    expect(s(-14.2)).toEqual(['pass', 'pass']);
    expect(s(-14.7)).toEqual(['warn', 'pass']);
    expect(s(-15.5)).toEqual(['fail', 'pass']);
    expect(s(-14, -0.4)).toEqual(['pass', 'fail']);
  });
});

describe('black / frozen / silent gates', () => {
  it('parses blackdetect and flags long black runs only in the middle of the video', () => {
    const log = `[blackdetect @ 0x1] black_start:0 black_end:0.4 black_duration:0.4
[blackdetect @ 0x1] black_start:30 black_end:31.5 black_duration:1.5
[blackdetect @ 0x1] black_start:89.5 black_end:90 black_duration:0.5`;
    const spans = parseBlackdetect(log);
    expect(spans).toHaveLength(3);
    expect(evaluateBlack(spans, 90).status).toBe('fail'); // the 1.5 s run at 30 s
    expect(evaluateBlack([spans[0]!, spans[2]!], 90).status).toBe('pass'); // fade in/out at the edges is fine
    expect(evaluateBlack([{ start: 30, end: 30.6, duration: 0.6 }], 90).status).toBe('warn');
  });

  it('parses freezedetect and thresholds at 6 s and 12 s', () => {
    const log = `lavfi.freezedetect.freeze_start: 10.2
lavfi.freezedetect.freeze_duration: 7.5
lavfi.freezedetect.freeze_end: 17.7`;
    const spans = parseFreezedetect(log);
    expect(spans).toEqual([{ start: 10.2, end: 17.7, duration: 7.5 }]);
    expect(evaluateFreeze(spans).status).toBe('warn');
    expect(evaluateFreeze([{ start: 0, end: 12, duration: 12 }]).status).toBe('fail');
    expect(evaluateFreeze([]).status).toBe('pass');
  });

  it('parses silencedetect and fails when the voice is mostly missing', () => {
    const log = `[silencedetect @ 0x1] silence_start: 5.0
[silencedetect @ 0x1] silence_end: 8.2 | silence_duration: 3.2`;
    const spans = parseSilencedetect(log);
    expect(spans).toEqual([{ start: 5, end: 8.2, duration: 3.2 }]);
    expect(evaluateSilence(spans, 90).status).toBe('warn');
    expect(evaluateSilence([{ start: 0, end: 50, duration: 50 }], 90).status).toBe('fail');
    expect(evaluateSilence([{ start: 5, end: 6, duration: 1 }], 90).status).toBe('pass');
  });
});

describe('captions gate', () => {
  const srt = `1
00:00:00,400 --> 00:00:02,000
Every law you live under

2
00:00:02,100 --> 00:00:04,000
started as an idea.
`;
  it('parses SRT cues', () => {
    expect(parseSrt(srt)).toEqual([
      { index: 1, startMs: 400, endMs: 2000, text: 'Every law you live under' },
      { index: 2, startMs: 2100, endMs: 4000, text: 'started as an idea.' },
    ]);
  });

  it('passes ordered cues and fails empty, backwards or overlapping ones; warns on reading speed', () => {
    expect(evaluateCaptions(parseSrt(srt)).status).toBe('pass');
    expect(evaluateCaptions([]).status).toBe('fail');
    expect(evaluateCaptions([{ index: 1, startMs: 500, endMs: 400, text: 'x' }]).status).toBe('fail');
    expect(evaluateCaptions([{ index: 1, startMs: 0, endMs: 1000, text: 'a' }, { index: 2, startMs: 900, endMs: 2000, text: 'b' }]).status).toBe('fail');
    expect(evaluateCaptions([{ index: 1, startMs: 0, endMs: 1000, text: 'x'.repeat(30) }]).status).toBe('warn');
  });
});

describe('overall', () => {
  it('is the worst status', () => {
    expect(overall([{ id: 'a', status: 'pass', detail: '' }, { id: 'b', status: 'warn', detail: '' }])).toBe('warn');
    expect(overall([{ id: 'a', status: 'warn', detail: '' }, { id: 'b', status: 'fail', detail: '' }])).toBe('fail');
    expect(overall([])).toBe('pass');
  });
});
