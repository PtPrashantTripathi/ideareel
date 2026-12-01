import type { Diag, Frame, ResolvedBeat } from '@ideareel/contracts';
import type { TemplateTiming } from '@ideareel/catalog';
import type { CompilerConfig } from './config.ts';
import { msToFramesCeil, type PreparedLine } from './lines.ts';

// Shot sequencing: lines, gaps, shots and transition windows on the integer 30 fps grid (spec part D steps 1-4, with the
// reconciliation of docs/DECISIONS.md: transitions only at scene boundaries, and across ANY shot or scene boundary holdOut +
// transition + holdIn is enforced even when the authored pause is 0).
//
//   time ->   |<-holdIn->| line | pause | line |<-holdOut->|<- slack/2 ->| overlap (d) |<- slack/2 ->|<-holdIn->| next shot's first line
//             speech never starts inside the overlap window, and the window is centred in the silent gap (the gap is stretched,
//             speech is never moved closer to it or shortened).

export interface ShotInput {
  id: string;
  lines: readonly PreparedLine[];
  /** catalog.timing(template). */
  timing: TemplateTiming;
  /** hold_ms as frames: a MINIMUM shot length. */
  holdFrames: number;
  /** Overlap frames entering this shot: > 0 only for the first shot of a scene that follows a non-cut transition. */
  dIn: number;
  /** Overlap frames leaving this shot (= the next shot's dIn). */
  dOut: number;
  /** True when the next shot belongs to another scene (chooses the default gap for a shot without lines). */
  sceneEnd: boolean;
}

export interface ShotBounds {
  /** Frames of picture before the first spoken frame, after any overlap. */
  holdIn: Frame;
  /** Frames after the last spoken frame, before any overlap. */
  holdOut: Frame;
  /** Minimum length of the whole shot: the template minimum or hold_ms, whichever is longer. */
  minFrames: Frame;
}

export const shotBounds = (timing: TemplateTiming, holdFrames: number, cfg: CompilerConfig): ShotBounds => ({
  holdIn: Math.max(cfg.holdInFrames, timing.leadIn),
  holdOut: Math.max(cfg.holdOutFrames, timing.tail),
  minFrames: Math.max(timing.min, holdFrames),
});

export interface PlacedLine {
  line: PreparedLine;
  from: Frame;
  /** Exclusive: from + line.frames. */
  to: Frame;
}

export interface PlacedShot {
  from: Frame;
  /** Exclusive end; includes the overlap with the next scene when this is a scene's last shot. */
  end: Frame;
  /** First spoken frame. */
  contentFrom: Frame;
  /** One past the last spoken frame. */
  contentTo: Frame;
  lines: PlacedLine[];
  beats: ResolvedBeat[];
}

/** Resolves a shot's beats once its lines are placed (their frames are absolute). */
export type ShotBeatsResolver = (shotIndex: number, lines: readonly PlacedLine[], contentFrom: Frame, contentTo: Frame) => ResolvedBeat[];

export function sequenceShots(shots: readonly ShotInput[], cfg: CompilerConfig, beatsOf: ShotBeatsResolver): { shots: PlacedShot[]; diags: Diag[] } {
  const diags: Diag[] = [];
  const placed: PlacedShot[] = [];
  let from: Frame = 0;
  let speechStart: Frame = 0;

  shots.forEach((shot, index) => {
    const bounds = shotBounds(shot.timing, shot.holdFrames, cfg);
    const first = index === 0 ? from + shot.dIn + bounds.holdIn : speechStart;

    // lines: S_j = E_{j-1} + ceil(pause_after_ms of the previous line); a pause of 0 is back to back
    const lines: PlacedLine[] = [];
    let cursor = first;
    shot.lines.forEach((line, j) => {
      lines.push({ line, from: cursor, to: cursor + line.frames });
      cursor += line.frames + (j + 1 < shot.lines.length ? msToFramesCeil(line.pauseAfterMs) : 0);
    });
    const lastLine = lines[lines.length - 1];
    const contentFrom = first;
    // a shot with no lines is silent: its "speech" is just long enough for the shot to reach its minimum length
    const contentTo = lastLine ? lastLine.to : first + Math.max(1, bounds.minFrames - shot.dIn - bounds.holdIn - bounds.holdOut - shot.dOut);

    const beats = beatsOf(index, lines, contentFrom, contentTo);

    // the shot may never be shorter than its minimum, needs room for both overlaps, and holds beatTail after its last beat
    const floorEnd = Math.max(from + bounds.minFrames, from + shot.dIn + shot.dOut + 1, beats.reduce((m, b) => Math.max(m, b.frame + shot.timing.beatTail), 0));

    let end: Frame;
    let nextFrom: Frame = 0;
    let nextSpeech: Frame = 0;
    const next = shots[index + 1];
    if (!next) {
      end = Math.max(contentTo + Math.max(bounds.holdOut, cfg.finalTailFrames), floorEnd);
    } else {
      const nextBounds = shotBounds(next.timing, next.holdFrames, cfg);
      const d = next.dIn;
      const authoredMs = lastLine ? lastLine.line.pauseAfterMs : shot.sceneEnd ? cfg.defaultPauseMs.scene : cfg.defaultPauseMs.shot;
      const authoredFrames = msToFramesCeil(authoredMs);
      const need = bounds.holdOut + d + nextBounds.holdIn;
      const gap = Math.max(authoredFrames, need);
      // the overlap window is centred in the silent gap; if the shot still has to grow (floorEnd) the gap grows with it
      end = Math.max(contentTo + bounds.holdOut + d + Math.floor((gap - need) / 2), floorEnd);
      nextFrom = end - d;
      nextSpeech = Math.max(contentTo + gap, end + nextBounds.holdIn);
      if (lastLine && nextSpeech - contentTo > authoredFrames) {
        const ms = Math.round(((nextSpeech - contentTo) * 1000) / 30);
        diags.push({
          level: 'info',
          code: 'GAP_EXTENDED',
          msg: `pause after ${lastLine.line.id} extended from ${lastLine.line.pauseAfterMs} ms to ${ms} ms (hold out ${bounds.holdOut} + transition ${d} + hold in ${nextBounds.holdIn} frames)`,
          ref: lastLine.line.id,
        });
      }
    }
    placed.push({ from, end, contentFrom, contentTo, lines, beats });
    from = nextFrom;
    speechStart = nextSpeech;
  });

  return { shots: placed, diags };
}
