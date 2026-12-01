import { ffmpeg, ffprobe, type ToolPaths } from '../proc.ts';

// Measurements through ffmpeg (ebur128) and ffprobe. The parsers are separate pure functions so they are tested on captured text.

export interface Loudness {
  /** Integrated loudness, LUFS (-Infinity for silence). */
  integrated: number;
  /** Loudness range, LU. */
  lra: number;
  /** True peak, dBTP (ebur128 reports it as "dBFS" in its summary). */
  truePeak: number;
  /** Relative gate used for the integrated value, LUFS. */
  threshold: number;
}

function summaryNumber(text: string, re: RegExp, label: string): number {
  const hit = re.exec(text)?.[1];
  if (hit === undefined) throw new Error(`could not read "${label}" from the ebur128 summary`);
  if (hit.endsWith('inf')) return hit.startsWith('-') ? -Infinity : Infinity;
  return Number(hit);
}

const VALUE = '(-?[\\d.]+|-?inf)';

/** Parse the `Summary:` block that `ebur128=peak=true` prints at the end of a run (on stderr). */
export function parseEbur128Summary(stderr: string): Loudness {
  const summary = stderr.slice(Math.max(0, stderr.lastIndexOf('Summary:')));
  return {
    integrated: summaryNumber(summary, new RegExp(`\\bI:\\s+${VALUE}\\s+LUFS`), 'I'),
    threshold: summaryNumber(summary, new RegExp(`Threshold:\\s+${VALUE}\\s+LUFS`), 'Threshold'),
    lra: summaryNumber(summary, new RegExp(`\\bLRA:\\s+${VALUE}\\s+LU\\b`), 'LRA'),
    truePeak: summaryNumber(summary, new RegExp(`\\bPeak:\\s+${VALUE}\\s+dBFS`), 'Peak'),
  };
}

/** EBU R128 integrated loudness, loudness range and true peak of a file's audio (works on wav and mp4). */
export async function measureLoudness(file: string, tools?: ToolPaths): Promise<Loudness> {
  const { stderr } = await ffmpeg(['-i', file, '-vn', '-af', 'ebur128=peak=true:framelog=quiet', '-f', 'null', '-'], tools);
  return parseEbur128Summary(stderr);
}

export interface MediaDurations {
  /** Seconds, undefined when the file has no such stream. */
  video?: number;
  audio?: number;
}

/** Stream durations from `ffprobe -of json` output. Falls back to the container duration when a stream reports none. */
export function parseProbeDurations(json: string): MediaDurations {
  const doc = JSON.parse(json) as { streams?: { codec_type?: string; duration?: string }[]; format?: { duration?: string } };
  const container = Number(doc.format?.duration);
  const pick = (type: string): number | undefined => {
    const stream = doc.streams?.find((s) => s.codec_type === type);
    if (!stream) return undefined;
    const own = Number(stream.duration);
    if (Number.isFinite(own) && stream.duration !== undefined) return own;
    return Number.isFinite(container) ? container : undefined;
  };
  const video = pick('video');
  const audio = pick('audio');
  return { ...(video === undefined ? {} : { video }), ...(audio === undefined ? {} : { audio }) };
}

export async function probeDurations(file: string, tools?: ToolPaths): Promise<MediaDurations> {
  const { stdout } = await ffprobe(['-show_entries', 'stream=codec_type,duration:format=duration', '-of', 'json', file], tools);
  return parseProbeDurations(stdout.toString('utf8'));
}
