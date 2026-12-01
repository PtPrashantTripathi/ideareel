// Final-file QA gates (docs/design/04-integration.md "FINAL-FILE QA GATES"). Pure parsers and evaluators; qa/run.ts feeds them real
// ffprobe/ffmpeg output. Every gate returns pass | warn | fail with a human sentence; `ideareel qa` exits 7 when any gate fails.

export type GateStatus = 'pass' | 'warn' | 'fail';
export interface GateResult {
  id: string;
  status: GateStatus;
  detail: string;
}

const gate = (id: string, status: GateStatus, detail: string): GateResult => ({ id, status, detail });

// ---------------------------------------------------------------- duration

export function evaluateDuration(actualS: number, targetS: number, limits = { minS: 60, maxS: 180, warnPct: 15, failPct: 25 }): GateResult {
  const dev = ((actualS - targetS) / targetS) * 100;
  const text = `${actualS.toFixed(1)} s (target ${targetS} s, ${dev >= 0 ? '+' : ''}${dev.toFixed(0)}%)`;
  if (actualS < limits.minS || actualS > limits.maxS) return gate('duration', 'fail', `${text} is outside ${limits.minS}-${limits.maxS} s`);
  if (Math.abs(dev) > limits.failPct) return gate('duration', 'fail', `${text} is more than ${limits.failPct}% off target`);
  if (Math.abs(dev) > limits.warnPct) return gate('duration', 'warn', `${text} is more than ${limits.warnPct}% off target`);
  return gate('duration', 'pass', text);
}

// ---------------------------------------------------------------- container / stream facts (ffprobe)

export interface ProbeFacts {
  width: number;
  height: number;
  fps: number;
  nbFrames: number;
  codec: string;
  pixFmt: string;
  colorSpace: string;
  audioCodec: string;
  audioRate: number;
  audioChannels: number;
  videoDurationS: number;
  audioDurationS: number;
  /** true when the moov atom precedes mdat (progressive playback / +faststart) */
  faststart: boolean;
}

export function evaluateProbe(f: ProbeFacts, expected: { width: number; height: number; totalFrames: number }): GateResult[] {
  const out: GateResult[] = [];
  out.push(
    f.width === expected.width && f.height === expected.height
      ? gate('size', 'pass', `${f.width}x${f.height}`)
      : gate('size', 'fail', `${f.width}x${f.height}, expected ${expected.width}x${expected.height}`),
  );
  out.push(Math.abs(f.fps - 30) < 0.01 ? gate('fps', 'pass', '30 fps') : gate('fps', 'fail', `${f.fps} fps, expected 30`));
  out.push(f.nbFrames === expected.totalFrames ? gate('frames', 'pass', `${f.nbFrames} frames`) : gate('frames', 'fail', `${f.nbFrames} frames, the timeline has ${expected.totalFrames}`));
  const videoOk = f.codec === 'h264' && f.pixFmt === 'yuv420p' && f.colorSpace === 'bt709';
  out.push(videoOk ? gate('video-format', 'pass', 'h264 yuv420p bt709') : gate('video-format', 'fail', `${f.codec} ${f.pixFmt} ${f.colorSpace}, expected h264 yuv420p bt709`));
  const audioOk = f.audioCodec === 'aac' && f.audioRate === 48000 && f.audioChannels === 2;
  out.push(audioOk ? gate('audio-format', 'pass', 'aac 48 kHz stereo') : gate('audio-format', 'fail', `${f.audioCodec} ${f.audioRate} Hz ${f.audioChannels}ch, expected aac 48000 Hz stereo`));
  out.push(f.faststart ? gate('faststart', 'pass', 'moov before mdat') : gate('faststart', 'warn', 'moov is after mdat: the video cannot start playing before it is fully downloaded'));
  const driftFrames = Math.abs(f.videoDurationS - f.audioDurationS) * 30;
  out.push(driftFrames <= 1 ? gate('av-sync', 'pass', `${driftFrames.toFixed(2)} frames of drift`) : gate('av-sync', 'fail', `video and audio differ by ${driftFrames.toFixed(1)} frames (limit 1)`));
  return out;
}

// ---------------------------------------------------------------- loudness (ebur128 summary)

export interface Loudness {
  integratedLufs: number;
  truePeakDb: number;
  lra: number;
}

export function parseEbur128(stderr: string): Loudness | null {
  const at = stderr.lastIndexOf('Integrated loudness');
  if (at < 0) return null;
  const summary = stderr.slice(at);
  const num = (re: RegExp): number | null => {
    const m = re.exec(summary)?.[1];
    return m === undefined ? null : Number(m);
  };
  const i = num(/I:\s+(-?[\d.]+) LUFS/);
  const lra = num(/LRA:\s+(-?[\d.]+) LU/);
  const peak = num(/Peak:\s+(-?[\d.]+) dBFS/);
  return i === null || lra === null || peak === null ? null : { integratedLufs: i, lra, truePeakDb: peak };
}

export function evaluateLoudness(l: Loudness, target = -14): GateResult[] {
  const off = Math.abs(l.integratedLufs - target);
  const loud = gate('loudness', off > 1.0 ? 'fail' : off > 0.5 ? 'warn' : 'pass', `${l.integratedLufs.toFixed(1)} LUFS (target ${target}, off by ${off.toFixed(1)} LU)`);
  const peak = gate('true-peak', l.truePeakDb > -1.0 ? 'fail' : 'pass', `${l.truePeakDb.toFixed(1)} dBTP (limit -1.0)`);
  return [loud, peak];
}

// ---------------------------------------------------------------- black frames

export interface Span {
  start: number;
  end: number;
  duration: number;
}

export function parseBlackdetect(stderr: string): Span[] {
  const spans: Span[] = [];
  for (const m of stderr.matchAll(/black_start:([\d.]+)\s+black_end:([\d.]+)\s+black_duration:([\d.]+)/g)) {
    spans.push({ start: Number(m[1]), end: Number(m[2]), duration: Number(m[3]) });
  }
  return spans;
}

/** A black run over 1.0 s that is not just the first/last half second fails; over 0.4 s warns. */
export function evaluateBlack(spans: Span[], totalS: number): GateResult {
  const inside = spans.filter((s) => s.start > 0.5 && s.end < totalS - 0.5);
  const worst = inside.reduce((m, s) => Math.max(m, s.duration), 0);
  if (worst > 1.0) return gate('black-frames', 'fail', `a ${worst.toFixed(1)} s black run in the middle of the video`);
  if (worst > 0.4) return gate('black-frames', 'warn', `a ${worst.toFixed(1)} s black run in the middle of the video`);
  return gate('black-frames', 'pass', inside.length === 0 ? 'none' : `${inside.length} short run(s)`);
}

// ---------------------------------------------------------------- frozen frames

export function parseFreezedetect(stderr: string): Span[] {
  const spans: Span[] = [];
  let start: number | null = null;
  for (const line of stderr.split('\n')) {
    const s = /lavfi\.freezedetect\.freeze_start:\s*([\d.]+)/.exec(line)?.[1];
    if (s !== undefined) start = Number(s);
    const d = /lavfi\.freezedetect\.freeze_duration:\s*([\d.]+)/.exec(line)?.[1];
    if (d !== undefined && start !== null) {
      spans.push({ start, end: start + Number(d), duration: Number(d) });
      start = null;
    }
  }
  return spans;
}

/** A picture that does not change for 6 s warns; 12 s fails (explainer holds are normally under 8 s and drift keeps pixels moving). */
export function evaluateFreeze(spans: Span[]): GateResult {
  const worst = spans.reduce((m, s) => Math.max(m, s.duration), 0);
  if (worst >= 12) return gate('frozen-frames', 'fail', `the picture is frozen for ${worst.toFixed(1)} s`);
  if (worst >= 6) return gate('frozen-frames', 'warn', `the picture is frozen for ${worst.toFixed(1)} s`);
  return gate('frozen-frames', 'pass', 'none');
}

// ---------------------------------------------------------------- silence

export function parseSilencedetect(stderr: string): Span[] {
  const spans: Span[] = [];
  let start: number | null = null;
  for (const line of stderr.split('\n')) {
    const s = /silence_start:\s*(-?[\d.]+)/.exec(line)?.[1];
    if (s !== undefined) start = Math.max(0, Number(s));
    const e = /silence_end:\s*([\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)/.exec(line);
    if (e && start !== null) {
      spans.push({ start, end: Number(e[1]), duration: Number(e[2]) });
      start = null;
    }
  }
  return spans;
}

/** Silent for more than 40% of the programme means the voice failed (fail); a 2.5 s+ gap inside the speech warns. */
export function evaluateSilence(spans: Span[], totalS: number): GateResult {
  const silent = spans.reduce((t, s) => t + s.duration, 0);
  const fraction = silent / totalS;
  if (fraction > 0.4) return gate('silence', 'fail', `${(fraction * 100).toFixed(0)}% of the programme is silent: the voice probably failed`);
  const long = spans.filter((s) => s.duration >= 2.5 && s.start > 1 && s.end < totalS - 1.5);
  if (long.length > 0) return gate('silence', 'warn', `${long.length} gap(s) of 2.5 s or more inside the programme (longest ${Math.max(...long.map((s) => s.duration)).toFixed(1)} s)`);
  return gate('silence', 'pass', `${(fraction * 100).toFixed(0)}% silent`);
}

// ---------------------------------------------------------------- captions files

export interface SrtCue {
  index: number;
  startMs: number;
  endMs: number;
  text: string;
}

const srtTime = (h: string, m: string, s: string, ms: string): number => ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1000 + Number(ms);

export function parseSrt(text: string): SrtCue[] {
  const cues: SrtCue[] = [];
  for (const block of text.replace(/\r/g, '').trim().split(/\n\n+/)) {
    const lines = block.split('\n');
    const time = /(\d+):(\d+):(\d+),(\d+)\s+-->\s+(\d+):(\d+):(\d+),(\d+)/.exec(lines[1] ?? '');
    if (!time) continue;
    cues.push({
      index: Number(lines[0]),
      startMs: srtTime(time[1]!, time[2]!, time[3]!, time[4]!),
      endMs: srtTime(time[5]!, time[6]!, time[7]!, time[8]!),
      text: lines.slice(2).join('\n'),
    });
  }
  return cues;
}

export function evaluateCaptions(cues: SrtCue[]): GateResult {
  if (cues.length === 0) return gate('captions', 'fail', 'no caption cues');
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i]!;
    if (c.endMs <= c.startMs) return gate('captions', 'fail', `cue ${c.index} ends before it starts`);
    const prev = cues[i - 1];
    if (prev && c.startMs < prev.endMs) return gate('captions', 'fail', `cue ${c.index} overlaps cue ${prev.index}`);
  }
  const fast = cues.filter((c) => c.text.replace(/\s/g, '').length / ((c.endMs - c.startMs) / 1000) > 20);
  if (fast.length > 0) return gate('captions', 'warn', `${fast.length} cue(s) are faster than 20 characters per second`);
  return gate('captions', 'pass', `${cues.length} cues`);
}

/** The worst status in a list. */
export function overall(results: readonly GateResult[]): GateStatus {
  if (results.some((r) => r.status === 'fail')) return 'fail';
  if (results.some((r) => r.status === 'warn')) return 'warn';
  return 'pass';
}
