import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import type { FormatId, ResolvedTimeline } from '@ideareel/contracts';
import { FORMAT_SIZE } from '@ideareel/contracts';
import {
  evaluateBlack,
  evaluateCaptions,
  evaluateDuration,
  evaluateFreeze,
  evaluateLoudness,
  evaluateProbe,
  evaluateSilence,
  parseBlackdetect,
  parseEbur128,
  parseFreezedetect,
  parseSilencedetect,
  parseSrt,
  type GateResult,
  type ProbeFacts,
} from './gates.ts';

// Runs the final-file gates on one rendered MP4 (and its SRT). Needs ffprobe and ffmpeg; never touches the network.

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  color_space?: string;
  r_frame_rate?: string;
  nb_frames?: string;
  duration?: string;
  sample_rate?: string;
  channels?: number;
}

function ffprobeJson(file: string): { streams: FfprobeStream[]; format: { duration?: string } } {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`ffprobe failed on ${file}: ${r.stderr.trim().slice(0, 300)}`);
  return JSON.parse(r.stdout) as { streams: FfprobeStream[]; format: { duration?: string } };
}

/** True when the moov atom comes before mdat (the file can start playing before it has fully downloaded). Reads only top-level box headers. */
export function hasFaststart(file: string): boolean {
  const fd = openSync(file, 'r');
  try {
    const size = statSync(file).size;
    const header = Buffer.alloc(16);
    let offset = 0;
    while (offset + 8 <= size) {
      readSync(fd, header, 0, 16, offset);
      let boxSize = header.readUInt32BE(0);
      const type = header.toString('latin1', 4, 8);
      if (type === 'moov') return true;
      if (type === 'mdat') return false;
      if (boxSize === 1) boxSize = Number(header.readBigUInt64BE(8));
      if (boxSize < 8) return false;
      offset += boxSize;
    }
    return false;
  } finally {
    closeSync(fd);
  }
}

export function probeFacts(file: string): ProbeFacts {
  const { streams, format } = ffprobeJson(file);
  const v = streams.find((s) => s.codec_type === 'video');
  const a = streams.find((s) => s.codec_type === 'audio');
  if (!v) throw new Error(`${file} has no video stream`);
  const [num, den] = (v.r_frame_rate ?? '0/1').split('/').map(Number);
  return {
    width: v.width ?? 0,
    height: v.height ?? 0,
    fps: (num ?? 0) / (den || 1),
    nbFrames: Number(v.nb_frames ?? 0),
    codec: v.codec_name ?? '',
    pixFmt: v.pix_fmt ?? '',
    colorSpace: v.color_space ?? '',
    audioCodec: a?.codec_name ?? '',
    audioRate: Number(a?.sample_rate ?? 0),
    audioChannels: a?.channels ?? 0,
    videoDurationS: Number(v.duration ?? format.duration ?? 0),
    audioDurationS: Number(a?.duration ?? 0),
    faststart: hasFaststart(file),
  };
}

export interface QaOptions {
  mp4: string;
  format: FormatId;
  timeline: ResolvedTimeline;
  /** SRT written next to the video, if any */
  srt?: string;
  /** development voices (macOS say, the fake engine) are for drafts only: a final render that used one fails unless explicitly allowed */
  usedDevVoice?: boolean;
  allowDevVoice?: boolean;
}

/** Run every final-file gate for one rendered format. */
export function runQa(opts: QaOptions): GateResult[] {
  const results: GateResult[] = [];
  const probe = probeFacts(opts.mp4);
  const size = FORMAT_SIZE[opts.format];
  results.push(evaluateDuration(opts.timeline.totalFrames / 30, opts.timeline.fit.targetS));
  results.push(...evaluateProbe(probe, { width: size.width, height: size.height, totalFrames: opts.timeline.totalFrames }));

  // one ffmpeg pass for all the analysers: black + frozen frames (video), silence + loudness (audio)
  const analysis = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-nostats', '-i', opts.mp4, '-vf', 'blackdetect=d=0.4:pix_th=0.10,freezedetect=n=0.001:d=6', '-af', 'silencedetect=n=-45dB:d=2.5,ebur128=peak=true', '-f', 'null', '-'],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  const log = analysis.stderr.replace(/\r/g, '\n');
  const totalS = opts.timeline.totalFrames / 30;
  const loud = parseEbur128(log);
  if (loud) results.push(...evaluateLoudness(loud));
  else results.push({ id: 'loudness', status: 'fail', detail: 'could not measure loudness' });
  results.push(evaluateBlack(parseBlackdetect(log), totalS));
  results.push(evaluateFreeze(parseFreezedetect(log)));
  results.push(evaluateSilence(parseSilencedetect(log), totalS));

  if (opts.srt && existsSync(opts.srt)) results.push(evaluateCaptions(parseSrt(readFileSync(opts.srt, 'utf8'))));
  if (opts.usedDevVoice && !opts.allowDevVoice) {
    results.push({ id: 'dev-voice', status: 'fail', detail: 'this video used a development voice (macOS "say" or the fake engine); use the real voice, or pass --allow-dev-voice' });
  }
  return results;
}
