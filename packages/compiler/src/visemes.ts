import type { Cast, Frame, Shape } from '@ideareel/contracts';

/**
 * STUB (M1). No character rig exists yet, so the only cast members that get a track are those with a character, and their track
 * is a closed mouth for the whole video. The real builder (phones -> mouth shapes, lead and smoothing) arrives in M4 and must
 * keep this return shape: per cast id, [frame, shape] keys that hold until the next key, first key [0, 'X'].
 */
export function buildVisemeStub(cast: readonly Cast[]): Record<string, [Frame, Shape][]> {
  const tracks: Record<string, [Frame, Shape][]> = {};
  for (const member of cast) if (member.char !== 'none') tracks[member.id] = [[0, 'X']];
  return tracks;
}
