import { FPS, type Diag } from '@ideareel/contracts';
import type { ToolPaths } from '../proc.ts';
import { measureLoudness, probeDurations, type Loudness } from './loudness.ts';

// Final-file audio gates (docs/design/04-integration.md "FINAL-FILE QA GATES"). Pure evaluators plus one function that measures a
// file and applies them. A failed gate is an `error` diag; the caller may remaster once with `preLimiterTrimDb: -1` and gate again.

export const AUDIO_GATES = {
  lufsTarget: -14,
  /** |I - target| above this fails, above `loudnessWarnLu` warns. */
  loudnessFailLu: 1.0,
  loudnessWarnLu: 0.5,
  /** True peak above this fails (the master is aimed at -2.1; AAC adds about 0.5). */
  truePeakFailDb: -1.0,
  /** |video duration - audio duration| above this many frames fails. */
  syncFailFrames: 1,
} as const;

export function loudnessGate(loudness: Loudness): Diag[] {
  const diags: Diag[] = [];
  const off = Math.abs(loudness.integrated - AUDIO_GATES.lufsTarget);
  const detail = `integrated loudness ${loudness.integrated.toFixed(1)} LUFS is ${off.toFixed(1)} LU from the ${AUDIO_GATES.lufsTarget} target`;
  if (!(off <= AUDIO_GATES.loudnessFailLu)) diags.push({ level: 'error', code: 'LOUDNESS_OFF', msg: `${detail} (limit ${AUDIO_GATES.loudnessFailLu})` });
  else if (off > AUDIO_GATES.loudnessWarnLu) diags.push({ level: 'warn', code: 'LOUDNESS_DRIFT', msg: `${detail} (warn above ${AUDIO_GATES.loudnessWarnLu})` });
  if (loudness.truePeak > AUDIO_GATES.truePeakFailDb) {
    diags.push({ level: 'error', code: 'TRUE_PEAK_HIGH', msg: `true peak ${loudness.truePeak.toFixed(1)} dBTP is above the ${AUDIO_GATES.truePeakFailDb} limit` });
  }
  return diags;
}

/** Gap between the video and audio streams in frames, or Infinity when either stream is missing. */
export function syncDiffFrames(videoSeconds: number | undefined, audioSeconds: number | undefined): number {
  if (videoSeconds === undefined || audioSeconds === undefined) return Infinity;
  return Math.abs(videoSeconds - audioSeconds) * FPS;
}

export function syncGate(videoSeconds: number | undefined, audioSeconds: number | undefined): Diag[] {
  if (videoSeconds === undefined) return [{ level: 'error', code: 'NO_VIDEO', msg: 'the file has no video stream' }];
  if (audioSeconds === undefined) return [{ level: 'error', code: 'NO_AUDIO', msg: 'the file has no audio stream' }];
  const diff = syncDiffFrames(videoSeconds, audioSeconds);
  if (diff > AUDIO_GATES.syncFailFrames + 1e-6) {
    return [
      {
        level: 'error',
        code: 'AV_SYNC',
        msg: `video is ${videoSeconds.toFixed(3)} s and audio ${audioSeconds.toFixed(3)} s: ${diff.toFixed(2)} frames apart (limit ${AUDIO_GATES.syncFailFrames})`,
      },
    ];
  }
  return [];
}

export interface AudioQa {
  /** false when any gate failed (an `error` diag). */
  ok: boolean;
  loudness: Loudness;
  videoSeconds?: number;
  audioSeconds?: number;
  syncDiffFrames: number;
  diags: Diag[];
}

/** Measure a muxed file (ebur128 + ffprobe) and apply the loudness, true-peak and A/V sync gates. */
export async function qaAudio(file: string, tools?: ToolPaths): Promise<AudioQa> {
  const [loudness, durations] = await Promise.all([measureLoudness(file, tools), probeDurations(file, tools)]);
  const diags = [...loudnessGate(loudness), ...syncGate(durations.video, durations.audio)];
  return {
    ok: !diags.some((d) => d.level === 'error'),
    loudness,
    ...(durations.video === undefined ? {} : { videoSeconds: durations.video }),
    ...(durations.audio === undefined ? {} : { audioSeconds: durations.audio }),
    syncDiffFrames: syncDiffFrames(durations.video, durations.audio),
    diags,
  };
}
