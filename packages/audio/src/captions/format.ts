import type { CaptionCue } from '@ideareel/contracts';

// SRT and WebVTT from the timeline's caption cues (captions.cues[format]). Pure and deterministic: the same cues always give the same
// bytes. The same cue list drives the burned-in captions (renderer) and the soft subtitles (mux), so the three can never disagree.

/** Frame to whole milliseconds, rounded to nearest: frame * 1000 / 30 -> floor((frame * 1000 + 15) / 30). */
export function frameToMs(frame: number): number {
  return Math.floor((frame * 1000 + 15) / 30);
}

/** `HH:MM:SS<sep>mmm`; hours are at least two digits and grow when needed. */
export function formatTimestamp(frame: number, separator: ',' | '.'): string {
  const total = frameToMs(frame);
  const ms = total % 1000;
  const seconds = Math.floor(total / 1000) % 60;
  const minutes = Math.floor(total / 60_000) % 60;
  const hours = Math.floor(total / 3_600_000);
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${two(hours)}:${two(minutes)}:${two(seconds)}${separator}${String(ms).padStart(3, '0')}`;
}

/** Cue lines joined with a newline. A newline inside a line would end the cue early, and an empty line would too: both are dropped. */
function cueText(cue: CaptionCue, escape: (line: string) => string): string {
  return cue.lines
    .map((line) => line.replace(/\s*\r?\n\s*/g, ' ').trim())
    .filter((line) => line !== '')
    .map(escape)
    .join('\n');
}

/** SubRip. Cues are numbered 1..n in the order given. */
export function toSrt(cues: readonly CaptionCue[]): string {
  return cues
    .map((cue, index) => `${index + 1}\n${formatTimestamp(cue.from, ',')} --> ${formatTimestamp(cue.to, ',')}\n${cueText(cue, (l) => l)}\n`)
    .join('\n');
}

const escapeVtt = (line: string): string => line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** WebVTT: `WEBVTT` header, `.mmm` timestamps, and text escaped (&, <, > are markup in VTT). */
export function toVtt(cues: readonly CaptionCue[]): string {
  const blocks = cues.map((cue) => `${formatTimestamp(cue.from, '.')} --> ${formatTimestamp(cue.to, '.')}\n${cueText(cue, escapeVtt)}\n`);
  return `WEBVTT\n\n${blocks.join('\n')}`;
}
