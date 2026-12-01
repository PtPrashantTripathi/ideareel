import { DEFAULT_EXPR, DEFAULT_POSE, type ResolvedShot } from '@ideareel/contracts';

// Layout actors and props -> ResolvedShot.actors / props. The storyboard names every actor of a shot; the compiler resolves what is
// left open: an empty pose or expression becomes the character's rest (pose.idle, expr.neutral), facing auto (and front) turns toward
// the middle of the frame, the view is front (the only one in v1) and the gaze is the viewer until a `look` beat says otherwise.
// Explainer storyboards have no actors; the layout is a loose object, so everything is read defensively.

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);

export function resolveActors(layout: Record<string, unknown>): ResolvedShot['actors'] {
  if (!Array.isArray(layout.actors)) return [];
  const out: ResolvedShot['actors'] = [];
  for (const a of layout.actors) {
    if (!isRecord(a) || typeof a.who !== 'string' || typeof a.slot !== 'string') continue;
    // 'auto' (and, in this front-view-only rig, 'front') face toward the middle of the frame: the right-hand slot looks left, every
    // other slot (left, and the lone center or host) looks right.
    const facing = a.facing === 'left' || a.facing === 'right' ? a.facing : a.slot === 'right' ? 'left' : 'right';
    out.push({ ref: a.who, slot: a.slot, view: 'front', facing, pose: str(a.pose) || DEFAULT_POSE, expr: str(a.expr) || DEFAULT_EXPR, look: 'viewer' });
  }
  return out;
}

export function resolveProps(layout: Record<string, unknown>): ResolvedShot['props'] {
  if (!Array.isArray(layout.props)) return [];
  const out: ResolvedShot['props'] = [];
  for (const p of layout.props) {
    if (!isRecord(p) || typeof p.ref !== 'string' || typeof p.slot !== 'string') continue;
    const heldBy = str(p.held_by);
    out.push({ ref: p.ref, slot: p.slot, ...(heldBy !== '' ? { heldBy } : {}) });
  }
  return out;
}
