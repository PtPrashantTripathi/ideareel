import type { Beat, Diag, Frame, ParsedAnchor, ResolvedBeat } from '@ideareel/contracts';

// Beat anchoring (docs/design/04 "Beat anchoring", DECISIONS "Beat lead").
//   - `{#aN}` markers name a display word; its time comes from the line's word frames.
//   - sync: on = word start, lead = word start minus the catalog's leadFrames for the act (the lead is applied EXACTLY ONCE, here;
//     timeline beat frames are final), after = word end.
//   - a trailing marker (wordIndex == words.length) means the end of its line.
//   - `start` / `end` are the first / last spoken frame of the shot; they carry no word, so `sync` does not apply to them.
//   - every frame is clamped into the spoken span [contentFrom, contentTo); a changed frame is reported as ANCHOR_CLAMPED.

/** The timing of one placed line as the beat resolver sees it: absolute frames. */
export interface BeatLine {
  id: string;
  from: Frame;
  to: Frame;
  words: readonly { from: Frame; to: Frame }[];
  anchors: readonly ParsedAnchor[];
}

export interface ResolveBeatsInput {
  shotId: string;
  /** The shot's authored beats, in authored order. */
  beats: readonly Beat[];
  lines: readonly BeatLine[];
  /** First spoken frame of the shot. */
  contentFrom: Frame;
  /** One past the last spoken frame of the shot (exclusive). */
  contentTo: Frame;
  /** catalog.beatAct(act).leadFrames. */
  leadFrames: (act: string) => number;
}

export interface ResolveBeatsOutput {
  /** Stable-sorted by frame; beats on the same frame keep their authored order. */
  beats: ResolvedBeat[];
  diags: Diag[];
}

function payload(beat: Beat): Omit<ResolvedBeat, 'frame' | 'src' | 'anchor'> {
  switch (beat.act) {
    case 'reveal':
      return { act: beat.act, target: beat.target };
    case 'emphasize':
      return { act: beat.act, target: beat.target, style: beat.style };
    case 'pose':
    case 'expr':
    case 'look':
    case 'emote':
      return { act: beat.act, who: beat.who, value: beat.value };
    case 'point':
      return { act: beat.act, who: beat.who, target: beat.target };
    case 'sfx':
      return { act: beat.act, ref: beat.ref };
    case 'camera':
      // ResolvedBeat has no move/focus fields: the camera move id travels in `ref`, the focus in `target`.
      return { act: beat.act, ref: beat.move, target: beat.focus };
  }
}

/** Stable sort by frame (Array.prototype.sort is stable, the index tie-break just makes the intent explicit). */
export function sortBeats<T extends { frame: Frame }>(beats: readonly T[]): T[] {
  return beats
    .map((beat, index) => ({ beat, index }))
    .sort((a, b) => a.beat.frame - b.beat.frame || a.index - b.index)
    .map((x) => x.beat);
}

export function resolveBeats(input: ResolveBeatsInput): ResolveBeatsOutput {
  const diags: Diag[] = [];
  const lo = input.contentFrom;
  const hi = Math.max(lo, input.contentTo - 1);

  const where = new Map<string, { line: BeatLine; wordIndex: number }>();
  for (const line of input.lines) for (const a of line.anchors) if (!where.has(a.id)) where.set(a.id, { line, wordIndex: a.wordIndex });

  const resolved: ResolvedBeat[] = [];
  input.beats.forEach((beat, index) => {
    const ref = `${input.shotId}.beats[${index}]`;
    let raw: Frame;
    let src: ResolvedBeat['src'];
    let anchor: ResolvedBeat['anchor'];

    if (beat.at === 'start') {
      raw = lo;
      src = 'start';
    } else if (beat.at === 'end') {
      raw = hi;
      src = 'end';
    } else {
      const hit = where.get(beat.at);
      if (!hit) {
        diags.push({ level: 'warn', code: 'ANCHOR_MISSING', msg: `${beat.act} beat anchors to ${beat.at}, which no line of the shot marks; placed at the shot's first spoken frame`, ref });
        raw = lo;
        src = 'start';
      } else {
        const word = hit.line.words[hit.wordIndex];
        // a trailing marker (or a word the timing does not cover) means the end of the line
        let base = word === undefined ? hit.line.to : beat.sync === 'after' ? word.to : word.from;
        if (beat.sync === 'lead') base -= input.leadFrames(beat.act);
        raw = base;
        src = 'word';
        anchor = { line: hit.line.id, word: hit.wordIndex };
      }
    }

    const frame = Math.min(hi, Math.max(lo, raw));
    if (frame !== raw && src === 'word') {
      diags.push({ level: 'info', code: 'ANCHOR_CLAMPED', msg: `${beat.act} beat at ${beat.at} resolved to frame ${raw}, clamped to ${frame} (spoken span ${lo}..${hi})`, ref });
    }
    resolved.push({ frame, ...payload(beat), src, ...(anchor ? { anchor } : {}) });
  });

  return { beats: sortBeats(resolved), diags };
}

export interface SynthesizeRevealsInput {
  shotId: string;
  /** Ordinal target groups in ordinal order, e.g. [['item1','item2','item3']]. Every member is hidden until revealed. */
  groups: readonly (readonly string[])[];
  /** The shot's resolved authored beats. */
  beats: readonly ResolvedBeat[];
  contentFrom: Frame;
  contentTo: Frame;
  minSpacing: Frame;
}

/**
 * Every ordinal target is hidden until revealed, so one without a reveal beat would never appear. Give each such target a
 * synthesized reveal: ordinal `t` of `N` lands at contentFrom + floor(t * span / N), so a group with no authored reveals is spread
 * evenly over the spoken span and a partly authored one still gets sensible neighbours. Synthesized reveals of one group stay in
 * ordinal order and at least `minSpacing` frames apart (a BEAT_SPACING warning when the speech is too short for that). Authored
 * reveals are never moved. Returns only the NEW beats.
 */
export function synthesizeReveals(input: SynthesizeRevealsInput): { beats: ResolvedBeat[]; diags: Diag[] } {
  const diags: Diag[] = [];
  const out: ResolvedBeat[] = [];
  const lo = input.contentFrom;
  const hi = Math.max(lo, input.contentTo - 1);
  const span = Math.max(1, input.contentTo - lo);

  for (const group of input.groups) {
    let prev: Frame | undefined; // the previous SYNTHESIZED reveal of this group
    group.forEach((target, t) => {
      if (input.beats.some((b) => b.act === 'reveal' && b.target === target)) return;
      let frame = lo + Math.floor((t * span) / group.length);
      if (prev !== undefined) frame = Math.max(frame, prev + input.minSpacing);
      frame = Math.min(hi, frame);
      if (prev !== undefined && frame - prev < input.minSpacing) {
        diags.push({ level: 'warn', code: 'BEAT_SPACING', msg: `reveal of ${target} is only ${frame - prev} frames after the previous synthesized one: the shot's speech is too short for ${group.length} items`, ref: input.shotId });
      }
      prev = frame;
      out.push({ frame, act: 'reveal', target, src: 'spread' });
      diags.push({ level: 'info', code: 'BEAT_SYNTHESIZED', msg: `no reveal beat for ${target}; synthesized one at frame ${frame}`, ref: input.shotId });
    });
  }
  return { beats: out, diags };
}
