import type { ResolvedBeat, ResolvedShot, Shape } from '@ideareel/contracts';

// The stick-figure rig, as pure geometry. A character is drawn in pencil and ink: a round head, an oval body, line arms and legs, a
// smile, optional sunglasses (the owner's reference sheet). Everything here is a pure function of the shot data and the
// frame number: poses are joint angles, the "hand-drawn" line wobble comes from a hash of (frame bucket, point), never from a clock or
// Math.random, so any frame can be rendered alone, in any order, in any browser, and come out the same.
//
// Local coordinates: a 400 x 525 box, x grows right, y grows down, the ground line is y = 495. A figure faces +x (to the right) in local
// space; a figure that faces left is the same drawing mirrored by the caller.

export const RIG_W = 400;
export const RIG_H = 525;
export const RIG_GROUND = 495;

export interface Pt {
  x: number;
  y: number;
}

/** Arm angles in degrees: 0 = hanging straight down, 90 = straight out sideways, 180 = straight up; negative bends back toward the body. */
export interface ArmAngles {
  upper: number;
  fore: number;
}

export interface PoseParams {
  /** the figure's own left arm is drawn on the viewer's left (the figure faces the viewer) */
  left: ArmAngles;
  right: ArmAngles;
  /** px the body leans toward +x */
  lean: number;
  /** px each foot is from the centre line */
  stance: number;
  /** px the knees bow outward (0 = straight legs) */
  knee: number;
  /** head tilt in degrees */
  tilt: number;
}

const rest = (upper: number, fore: number): ArmAngles => ({ upper, fore });

export const POSES: Record<string, PoseParams> = {
  'pose.idle': { left: rest(24, 8), right: rest(24, 8), lean: 0, stance: 26, knee: 0, tilt: 0 },
  'pose.talk': { left: rest(24, 8), right: rest(66, 104), lean: 4, stance: 30, knee: 8, tilt: 2 },
  'pose.wave': { left: rest(24, 8), right: rest(138, 162), lean: 0, stance: 26, knee: 0, tilt: -3 },
  'pose.arms_up': { left: rest(148, 166), right: rest(148, 166), lean: 0, stance: 34, knee: 10, tilt: 0 },
  'pose.hips': { left: rest(50, -40), right: rest(50, -40), lean: 0, stance: 30, knee: 6, tilt: 0 },
  'pose.point': { left: rest(24, 8), right: rest(86, 92), lean: 8, stance: 32, knee: 0, tilt: 3 },
  'pose.think': { left: rest(24, 8), right: rest(38, -152), lean: -3, stance: 24, knee: 0, tilt: -6 },
  'pose.shrug': { left: rest(64, 118), right: rest(64, 118), lean: 0, stance: 28, knee: 0, tilt: 4 },
};
export const DEFAULT_POSE = 'pose.idle';

/** What the face does. Eyes and brows are discrete drawings, so an expression change is a clean cut (like frame-by-frame animation). */
export interface ExpressionParams {
  eyes: 'ticks' | 'arcs' | 'rings' | 'lids' | 'dots';
  /** brow tilt in px for the inner end: positive = angry (inner ends down), negative = sad (inner ends up); 0 = no brows */
  brow: number;
  /** one brow higher than the other (px) */
  browSkew: number;
  /** curvature of the resting mouth: positive = smile, negative = frown, 0 = flat */
  smile: number;
  /** extra wobble of the mouth line (confused) */
  wavy: boolean;
}

export const EXPRESSIONS: Record<string, ExpressionParams> = {
  'expr.neutral': { eyes: 'ticks', brow: 0, browSkew: 0, smile: 0.55, wavy: false },
  'expr.happy': { eyes: 'arcs', brow: 0, browSkew: 0, smile: 1, wavy: false },
  'expr.surprised': { eyes: 'rings', brow: -5, browSkew: 0, smile: 0, wavy: false },
  'expr.sad': { eyes: 'ticks', brow: -7, browSkew: 0, smile: -0.7, wavy: false },
  'expr.thinking': { eyes: 'dots', brow: 0, browSkew: 6, smile: 0, wavy: false },
  'expr.angry': { eyes: 'ticks', brow: 8, browSkew: 0, smile: -0.5, wavy: false },
  'expr.smug': { eyes: 'lids', brow: 0, browSkew: 5, smile: 0.9, wavy: false },
  'expr.confused': { eyes: 'dots', brow: -3, browSkew: 5, smile: 0, wavy: true },
};
export const DEFAULT_EXPR = 'expr.neutral';

/** Where the eyes look, in px of pupil/tick offset. */
export const LOOKS: Record<string, Pt> = {
  viewer: { x: 0, y: 0 },
  left: { x: -6, y: 0 },
  right: { x: 6, y: 0 },
  up: { x: 0, y: -5 },
  down: { x: 0, y: 5 },
};

// ---------------------------------------------------------------- the hand-drawn wobble

/** Stable noise in [-1, 1) from a few numbers (a sine hash). No state, no clock. */
export function noise(a: number, b = 0, c = 0): number {
  const n = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453123;
  return (n - Math.floor(n)) * 2 - 1;
}

/** Frames the drawing holds before the line "boils" to a new wobble (7.5 drawings per second at 30 fps: the pencil-test look). */
export const BOIL_FRAMES = 4;
export const boilBucket = (frame: number): number => Math.floor(frame / BOIL_FRAMES);

/**
 * A hand-drawn polyline: resampled every ~`step` px, each point nudged perpendicular to the line by noise, drawn as a smooth curve
 * through the midpoints. `seed` identifies the stroke, `bucket` the drawing (changes every BOIL_FRAMES frames).
 */
export function pencilPath(points: readonly Pt[], seed: number, bucket: number, amp = 1.6, step = 26): string {
  if (points.length < 2) return '';
  const dense: Pt[] = [points[0] as Pt];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as Pt;
    const b = points[i] as Pt;
    const n = Math.max(1, Math.round(Math.hypot(b.x - a.x, b.y - a.y) / step));
    for (let k = 1; k <= n; k++) dense.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
  }
  const wobbled = dense.map((p, i) => {
    const prev = dense[Math.max(0, i - 1)] as Pt;
    const next = dense[Math.min(dense.length - 1, i + 1)] as Pt;
    const len = Math.hypot(next.x - prev.x, next.y - prev.y) || 1;
    const nx = -(next.y - prev.y) / len;
    const ny = (next.x - prev.x) / len;
    const d = noise(seed + i * 0.37, bucket, 1) * amp;
    return { x: p.x + nx * d + noise(seed, bucket, i) * amp * 0.25, y: p.y + ny * d };
  });
  return smooth(wobbled, false);
}

/** A hand-drawn closed ellipse (a head, a torso, a foot, an open mouth). */
export function pencilEllipse(cx: number, cy: number, rx: number, ry: number, seed: number, bucket: number, amp = 1.6): string {
  const count = Math.max(14, Math.round((rx + ry) / 5));
  const pts: Pt[] = [];
  for (let i = 0; i < count; i++) {
    const t = (i / count) * Math.PI * 2;
    const r = 1 + (noise(seed + i * 0.61, bucket, 2) * amp) / Math.max(rx, ry, 1);
    pts.push({ x: cx + Math.cos(t) * rx * r, y: cy + Math.sin(t) * ry * r });
  }
  return smooth(pts, true);
}

const f2 = (v: number): string => (Math.round(v * 100) / 100).toString();

/** Smooth path through the midpoints of consecutive points, using the points themselves as quadratic controls. */
function smooth(points: readonly Pt[], closed: boolean): string {
  const n = points.length;
  if (n === 0) return '';
  if (n === 1) return `M${f2((points[0] as Pt).x)} ${f2((points[0] as Pt).y)}`;
  const mid = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  if (closed) {
    const start = mid(points[n - 1] as Pt, points[0] as Pt);
    let d = `M${f2(start.x)} ${f2(start.y)}`;
    for (let i = 0; i < n; i++) {
      const p = points[i] as Pt;
      const m = mid(p, points[(i + 1) % n] as Pt);
      d += `Q${f2(p.x)} ${f2(p.y)} ${f2(m.x)} ${f2(m.y)}`;
    }
    return `${d}Z`;
  }
  let d = `M${f2((points[0] as Pt).x)} ${f2((points[0] as Pt).y)}`;
  for (let i = 1; i < n - 1; i++) {
    const p = points[i] as Pt;
    const m = mid(p, points[i + 1] as Pt);
    d += `Q${f2(p.x)} ${f2(p.y)} ${f2(m.x)} ${f2(m.y)}`;
  }
  const last = points[n - 1] as Pt;
  return `${d}L${f2(last.x)} ${f2(last.y)}`;
}

// ---------------------------------------------------------------- per-frame state of one actor

export interface ActorFigure {
  pose: PoseParams;
  expr: ExpressionParams;
  look: Pt;
  mouth: Shape;
  shades: boolean;
  blink: boolean;
  /** an emote bubble to draw (emote.idea ...), or null */
  emote: string | null;
  /** 0..1 progress of the emote's entrance */
  emoteProgress: number;
  /** vertical breathing / talking bounce in px */
  bob: number;
  /** the drawing identity: stable per actor so two characters never share a wobble */
  seed: number;
  /** the pencil "boil" bucket */
  bucket: number;
  /** 1 when this actor is the one speaking: gestures get livelier */
  speaking: boolean;
}

export const POSE_BLEND_FRAMES = 9;
export const EMOTE_FRAMES = 54;

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const easeInOut = (t: number): number => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

const lerpArm = (a: ArmAngles, b: ArmAngles, t: number): ArmAngles => ({ upper: lerp(a.upper, b.upper, t), fore: lerp(a.fore, b.fore, t) });

export function blendPose(a: PoseParams, b: PoseParams, t: number): PoseParams {
  return { left: lerpArm(a.left, b.left, t), right: lerpArm(a.right, b.right, t), lean: lerp(a.lean, b.lean, t), stance: lerp(a.stance, b.stance, t), knee: lerp(a.knee, b.knee, t), tilt: lerp(a.tilt, b.tilt, t) };
}

const poseOf = (id: string): PoseParams => POSES[id] ?? (POSES[DEFAULT_POSE] as PoseParams);

/** Stable small integer from an id ("juno" -> 4821...): per-actor seeds without any shared state. */
export function seedOf(id: string): number {
  let h = 7;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 9973;
  return h;
}

export interface ActorInput {
  ref: string;
  pose: string;
  expr: string;
  look: string;
  shades: boolean;
}

/** Last event of a kind for this actor at or before `frame`, with the one before it (for blending). */
function history(beats: readonly ResolvedBeat[], act: string, who: string, shotFrom: number, frame: number): { current: ResolvedBeat | null; previous: ResolvedBeat | null } {
  const mine = beats.filter((b) => b.act === act && b.who === who && b.frame - shotFrom <= frame).sort((a, b) => a.frame - b.frame);
  return { current: mine[mine.length - 1] ?? null, previous: mine[mine.length - 2] ?? null };
}

/** The mouth shape at an absolute timeline frame: the last key at or before it (keys hold until the next). 'X' when there is no track. */
export function mouthAt(keys: readonly (readonly [number, Shape])[] | undefined, absoluteFrame: number): Shape {
  if (!keys || keys.length === 0) return 'X';
  let lo = 0;
  let hi = keys.length - 1;
  let found: Shape = 'X';
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const key = keys[mid] as readonly [number, Shape];
    if (key[0] <= absoluteFrame) {
      found = key[1];
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** Everything needed to draw one actor on one frame of a shot. `frame` is relative to the shot start. */
export function figureAt(actor: ActorInput, shot: Pick<ResolvedShot, 'from' | 'beats' | 'lines'>, visemes: Record<string, [number, Shape][]>, frame: number): ActorFigure {
  const abs = shot.from + frame;
  const beats = shot.beats;

  const poseHistory = history(beats, 'pose', actor.ref, shot.from, frame);
  const currentPoseId = poseHistory.current?.value ?? actor.pose;
  const previousPoseId = poseHistory.current ? (poseHistory.previous?.value ?? actor.pose) : currentPoseId;
  const sinceChange = poseHistory.current ? frame - (poseHistory.current.frame - shot.from) : POSE_BLEND_FRAMES;
  let pose = blendPose(poseOf(previousPoseId), poseOf(currentPoseId), easeInOut(Math.min(1, sinceChange / POSE_BLEND_FRAMES)));

  const speaking = shot.lines.some((l) => l.cast === actor.ref && l.from <= abs && abs < l.to);
  // alive even when told to stand still: breathing, a slow weight shift, and a lively hand while speaking
  const seed = seedOf(actor.ref);
  const breathe = Math.sin((abs + seed) / 15) * 1.6;
  const waving = currentPoseId === 'pose.wave' ? Math.sin(abs / 3.2) * 16 : 0;
  const gesture = speaking ? Math.sin((abs + seed) / 5.5) * (currentPoseId === 'pose.talk' || currentPoseId === 'pose.point' ? 9 : 5) : 0;
  pose = { ...pose, right: { upper: pose.right.upper + gesture * 0.6, fore: pose.right.fore + waving + gesture }, lean: pose.lean + Math.sin((abs + seed) / 41) * 2 };

  const exprHistory = history(beats, 'expr', actor.ref, shot.from, frame);
  const exprId = exprHistory.current?.value ?? actor.expr;
  const lookId = history(beats, 'look', actor.ref, shot.from, frame).current?.value ?? actor.look;
  const emoteBeat = history(beats, 'emote', actor.ref, shot.from, frame).current;
  const emoteAge = emoteBeat ? frame - (emoteBeat.frame - shot.from) : Number.POSITIVE_INFINITY;

  // a blink every ~3.2 s, staggered per actor, 4 frames long
  const blink = (abs + seed * 7) % 97 < 4;

  return {
    pose,
    expr: EXPRESSIONS[exprId] ?? (EXPRESSIONS[DEFAULT_EXPR] as ExpressionParams),
    look: LOOKS[lookId] ?? (LOOKS.viewer as Pt),
    mouth: speaking ? mouthAt(visemes[actor.ref], abs) : 'X',
    shades: actor.shades,
    blink,
    emote: emoteAge >= 0 && emoteAge < EMOTE_FRAMES ? (emoteBeat?.value ?? null) : null,
    emoteProgress: Math.min(1, Math.max(0, emoteAge / 9)),
    bob: breathe + (speaking ? Math.sin(abs / 4) * 1.2 : 0),
    seed,
    bucket: boilBucket(abs),
    speaking,
  };
}

// ---------------------------------------------------------------- geometry

export type Fill = 'surface' | 'ink' | 'none';

/** One thing to draw: an SVG path with a role-independent fill and width. The React layer only prints these. */
export interface Primitive {
  d: string;
  fill: Fill;
  /** stroke width in local px; 0 = no stroke */
  width: number;
  /** 1 for the main line, less for the thin second pass that gives the pencil look */
  opacity: number;
}

const dirOf = (side: -1 | 1, angle: number): Pt => {
  const a = (angle * Math.PI) / 180;
  return { x: side * Math.sin(a), y: Math.cos(a) };
};

const TORSO = { cx: 200, cy: 232, rx: 58, ry: 102 };
const HEAD_R = 64;
const UPPER = 70;
const FORE = 66;
const INK_W = 6;

export interface Joints {
  head: Pt;
  neck: Pt;
  shoulderL: Pt;
  shoulderR: Pt;
  elbowL: Pt;
  handL: Pt;
  elbowR: Pt;
  handR: Pt;
  hipL: Pt;
  hipR: Pt;
  kneeL: Pt;
  kneeR: Pt;
  footL: Pt;
  footR: Pt;
}

export function jointsOf(f: ActorFigure): Joints {
  const { pose } = f;
  const lean = pose.lean;
  const top = (y: number): number => 200 + lean * Math.max(0, (330 - y) / 330);
  const shoulderL: Pt = { x: top(160) - 41, y: 160 + f.bob * 0.4 };
  const shoulderR: Pt = { x: top(160) + 41, y: 160 + f.bob * 0.4 };
  const arm = (shoulder: Pt, side: -1 | 1, angles: ArmAngles): { elbow: Pt; hand: Pt } => {
    const u = dirOf(side, angles.upper);
    const elbow = { x: shoulder.x + u.x * UPPER, y: shoulder.y + u.y * UPPER };
    const fo = dirOf(side, angles.fore);
    return { elbow, hand: { x: elbow.x + fo.x * FORE, y: elbow.y + fo.y * FORE } };
  };
  const L = arm(shoulderL, -1, pose.left);
  const R = arm(shoulderR, 1, pose.right);
  const hipL: Pt = { x: 174, y: 320 };
  const hipR: Pt = { x: 226, y: 320 };
  const footL: Pt = { x: 200 - pose.stance, y: RIG_GROUND };
  const footR: Pt = { x: 200 + pose.stance, y: RIG_GROUND };
  return {
    head: { x: top(70) + 0, y: 70 + f.bob * 0.6 },
    neck: { x: top(132), y: 132 },
    shoulderL,
    shoulderR,
    elbowL: L.elbow,
    handL: L.hand,
    elbowR: R.elbow,
    handR: R.hand,
    hipL,
    hipR,
    kneeL: { x: (hipL.x + footL.x) / 2 - pose.knee, y: (hipL.y + footL.y) / 2 },
    kneeR: { x: (hipR.x + footR.x) / 2 + pose.knee, y: (hipR.y + footR.y) / 2 },
    footL,
    footR,
  };
}

function mouthPrimitives(f: ActorFigure, c: Pt, seed: number, bucket: number): Primitive[] {
  const my = c.y + 29;
  const shape = f.mouth;
  const open = (rx: number, ry: number): Primitive[] => [{ d: pencilEllipse(c.x, my + ry * 0.4, rx, ry, seed + 90, bucket, 1), fill: 'ink', width: 3, opacity: 1 }];
  switch (shape) {
    case 'A':
      return [{ d: pencilPath([{ x: c.x - 14, y: my + 3 }, { x: c.x + 14, y: my + 3 }], seed + 90, bucket, 0.8), fill: 'none', width: 4, opacity: 1 }];
    case 'B':
      return open(15, 4.5);
    case 'C':
      return open(14, 9);
    case 'D':
      return open(18, 13);
    case 'E':
      return open(9, 9);
    case 'F':
      return open(6, 6);
    case 'G':
      return [{ d: pencilPath([{ x: c.x - 15, y: my + 2 }, { x: c.x + 15, y: my + 2 }], seed + 90, bucket, 0.8), fill: 'none', width: 4, opacity: 1 }, { d: pencilPath([{ x: c.x - 9, y: my + 2 }, { x: c.x - 9, y: my + 8 }], seed + 91, bucket, 0.6), fill: 'none', width: 3, opacity: 1 }];
    case 'H':
      return open(13, 6.5);
    default: {
      // the resting mouth: a smile whose curve comes from the expression
      const s = f.expr.smile;
      const half = 17;
      const sag = 16 * s;
      const pts: Pt[] = [{ x: c.x - half, y: my - sag * 0.2 }, { x: c.x - half * 0.5, y: my + sag * 0.55 }, { x: c.x, y: my + sag * 0.75 }, { x: c.x + half * 0.5, y: my + sag * 0.55 }, { x: c.x + half, y: my - sag * 0.2 }];
      const wavy = f.expr.wavy ? pts.map((p, i) => ({ x: p.x, y: p.y + (i % 2 === 0 ? -3 : 3) })) : pts;
      return [{ d: pencilPath(wavy, seed + 90, bucket, 0.8, 12), fill: 'none', width: 4.2, opacity: 1 }];
    }
  }
}

function eyePrimitives(f: ActorFigure, c: Pt, seed: number, bucket: number): Primitive[] {
  const out: Primitive[] = [];
  const e = f.expr;
  const ex = 23;
  const ey = c.y - 4;
  const lx = f.look.x;
  const ly = f.look.y;
  const closed = f.blink && e.eyes !== 'arcs';
  for (const side of [-1, 1] as const) {
    const x = c.x + side * ex + lx;
    const y = ey + ly;
    if (closed || e.eyes === 'lids') {
      out.push({ d: pencilPath([{ x: x - 7, y }, { x: x + 7, y }], seed + 70 + side, bucket, 0.6, 14), fill: 'none', width: 4, opacity: 1 });
    } else if (e.eyes === 'arcs') {
      out.push({ d: pencilPath([{ x: x - 8, y: y + 3 }, { x, y: y - 5 }, { x: x + 8, y: y + 3 }], seed + 70 + side, bucket, 0.6, 9), fill: 'none', width: 4, opacity: 1 });
    } else if (e.eyes === 'rings') {
      out.push({ d: pencilEllipse(x, y, 6.5, 7.5, seed + 70 + side, bucket, 0.6), fill: 'none', width: 3.6, opacity: 1 });
    } else if (e.eyes === 'dots') {
      out.push({ d: pencilEllipse(x, y, 3.4, 3.4, seed + 70 + side, bucket, 0.4), fill: 'ink', width: 2, opacity: 1 });
    } else {
      out.push({ d: pencilPath([{ x, y: y - 7 }, { x, y: y + 7 }], seed + 70 + side, bucket, 0.6, 14), fill: 'none', width: 4.4, opacity: 1 });
    }
    if (e.brow !== 0 || e.browSkew !== 0) {
      // outer end level, inner end lower (angry, positive) or higher (sad, negative); the right brow can sit higher (skew)
      const by = c.y - 24 - (side === 1 ? e.browSkew : 0);
      const outer: Pt = { x: x + side * 10, y: by };
      const inner: Pt = { x: x - side * 8, y: by + e.brow };
      out.push({ d: pencilPath([outer, inner], seed + 60 + side, bucket, 0.5, 18), fill: 'none', width: 3.6, opacity: 1 });
    }
  }
  return out;
}

function shadesPrimitives(c: Pt, seed: number, bucket: number): Primitive[] {
  const y = c.y - 16;
  const lens = (x0: number, s: number): Primitive => ({
    d: pencilPath([{ x: x0, y }, { x: x0 + 32, y }, { x: x0 + 32, y: y + 16 }, { x: x0, y: y + 16 }, { x: x0, y }], seed + 80 + s, bucket, 0.5, 10),
    fill: 'ink',
    width: 3.4,
    opacity: 1,
  });
  return [lens(c.x - 48, 0), lens(c.x + 16, 1), { d: pencilPath([{ x: c.x - 14, y: y + 4 }, { x: c.x + 14, y: y + 4 }], seed + 84, bucket, 0.4, 14), fill: 'none', width: 3.4, opacity: 1 }];
}

/** The whole figure, back to front. Pure: same figure + same frame bucket = same strings. */
export function figurePrimitives(f: ActorFigure): Primitive[] {
  const j = jointsOf(f);
  const { seed, bucket } = f;
  const out: Primitive[] = [];
  const line = (pts: Pt[], s: number, width = INK_W): void => {
    out.push({ d: pencilPath(pts, seed + s, bucket), fill: 'none', width, opacity: 1 });
    // the thin second pass, drawn a little differently, is what makes it look like pencil rather than vector
    out.push({ d: pencilPath(pts, seed + s + 500, bucket + 1, 2.2), fill: 'none', width: 1.8, opacity: 0.55 });
  };
  const blob = (cx: number, cy: number, rx: number, ry: number, s: number, fill: Fill): void => {
    out.push({ d: pencilEllipse(cx, cy, rx, ry, seed + s, bucket), fill, width: INK_W, opacity: 1 });
    out.push({ d: pencilEllipse(cx, cy, rx, ry, seed + s + 500, bucket + 1, 2.4), fill: 'none', width: 1.8, opacity: 0.55 });
  };

  // legs and feet
  line([j.hipL, j.kneeL, j.footL], 1);
  line([j.hipR, j.kneeR, j.footR], 2);
  blob(j.footL.x - 12, j.footL.y - 3, 20, 7, 3, 'surface');
  blob(j.footR.x + 12, j.footR.y - 3, 20, 7, 4, 'surface');
  // body, then arms over it
  blob(TORSO.cx + f.pose.lean * 0.45, TORSO.cy + f.bob * 0.3, TORSO.rx, TORSO.ry, 5, 'surface');
  line([j.shoulderL, j.elbowL, j.handL], 6);
  line([j.shoulderR, j.elbowR, j.handR], 7);
  // head
  const tilt = (f.pose.tilt * Math.PI) / 180;
  const rot = (p: Pt): Pt => ({ x: j.neck.x + (p.x - j.neck.x) * Math.cos(tilt) - (p.y - j.neck.y) * Math.sin(tilt), y: j.neck.y + (p.x - j.neck.x) * Math.sin(tilt) + (p.y - j.neck.y) * Math.cos(tilt) });
  const c = rot(j.head);
  blob(c.x, c.y, HEAD_R, HEAD_R, 8, 'surface');
  out.push(...eyePrimitives(f, c, seed, bucket));
  out.push(...mouthPrimitives(f, c, seed, bucket));
  if (f.shades) out.push(...shadesPrimitives(c, seed, bucket));
  return out;
}

/** Small marks above the head: a lightbulb, a question mark, an exclamation mark, a sweat drop. They pop in over a few frames. */
export function emotePrimitives(f: ActorFigure, flipped = false): Primitive[] {
  if (f.emote === null) return [];
  const j = jointsOf(f);
  const s = 0.5 + 0.5 * easeInOut(f.emoteProgress);
  // the mark sits up and to the front-right of the head; a mirrored figure gets it on the mirrored side, with the glyph itself unmirrored
  const o: Pt = { x: flipped ? RIG_W - j.head.x - 78 : j.head.x + 78, y: j.head.y - 78 };
  const P = (x: number, y: number): Pt => ({ x: o.x + x * s, y: o.y + y * s });
  const { seed, bucket } = f;
  const stroke = (pts: Pt[], n: number, width = 4.5): Primitive => ({ d: pencilPath(pts, seed + 200 + n, bucket, 1), fill: 'none', width, opacity: 1 });
  switch (f.emote) {
    case 'emote.idea':
      return [
        { d: pencilEllipse(o.x, o.y, 20 * s, 22 * s, seed + 210, bucket, 1), fill: 'surface', width: 4.5, opacity: 1 },
        stroke([P(-9, 26), P(9, 26)], 1),
        stroke([P(-7, 34), P(7, 34)], 2),
        stroke([P(0, -38), P(0, -50)], 3),
        stroke([P(-32, -22), P(-42, -30)], 4),
        stroke([P(32, -22), P(42, -30)], 5),
      ];
    case 'emote.question':
      return [stroke([P(-14, -18), P(-12, -34), P(2, -42), P(16, -34), P(14, -18), P(0, -6), P(0, 8)], 1, 6), { d: pencilEllipse(o.x, o.y + 22 * s, 4 * s, 4 * s, seed + 211, bucket, 0.3), fill: 'ink', width: 2, opacity: 1 }];
    case 'emote.exclaim':
      return [stroke([P(0, -44), P(0, -6)], 1, 8), { d: pencilEllipse(o.x, o.y + 12 * s, 4.5 * s, 4.5 * s, seed + 212, bucket, 0.3), fill: 'ink', width: 2, opacity: 1 }];
    case 'emote.sweat':
      return [{ d: pencilPath([P(0, -30), P(-14, -4), P(-10, 12), P(0, 16), P(10, 12), P(14, -4), P(0, -30)], seed + 213, bucket, 0.8, 10), fill: 'surface', width: 4, opacity: 1 }];
    default:
      return [];
  }
}
