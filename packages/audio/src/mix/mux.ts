import { produceAtomic } from '../fsx.ts';
import { ffmpeg, type ToolPaths } from '../proc.ts';

export interface MuxOptions {
  /** The muted video the renderer produced; its stream is copied, never re-encoded. */
  video: string;
  /** master.wav from masterAudio(). */
  masterWav: string;
  /** Optional SRT; embedded as a soft mov_text track (players can toggle it; nothing is burned in). */
  srt?: string;
  /** Output MP4. Written atomically. */
  out: string;
  tools?: ToolPaths;
}

/** ffmpeg arguments for the mux (everything except the output path), exposed for golden tests. */
export function muxArgs(options: Pick<MuxOptions, 'video' | 'masterWav' | 'srt'>): string[] {
  const subs = options.srt !== undefined;
  return [
    '-i', options.video,
    '-i', options.masterWav,
    ...(subs ? ['-i', options.srt as string] : []),
    '-map', '0:v',
    '-map', '1:a',
    ...(subs ? ['-map', '2:s'] : []),
    '-c:v', 'copy',
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
    ...(subs ? ['-c:s', 'mov_text', '-metadata:s:s:0', 'language=eng'] : []),
    '-movflags', '+faststart',
  ];
}

/** Mux the muted video with the mastered audio: video copied, AAC 192k, moov first (+faststart). */
export async function muxFinal(options: MuxOptions): Promise<string> {
  await produceAtomic(options.out, async (temp) => {
    await ffmpeg([...muxArgs(options), temp], options.tools);
  });
  return options.out;
}
