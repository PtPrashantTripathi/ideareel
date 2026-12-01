import type { CatalogView } from '@ideareel/catalog';
import type { ResolvedTimeline } from '@ideareel/contracts';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Every catalog asset a compiled video actually uses: backgrounds, templates, transitions, camera moves, icons, props, characters,
 * beat references (SFX and camera moves), music, the cast's voices, the palette, and the fonts the renderer bundles.
 * credits.txt lists only these (see creditsText), so a video never credits an asset it does not contain.
 */
export function usedAssetIds(timeline: ResolvedTimeline, voiceIds: readonly string[], view: CatalogView): string[] {
  const ids = new Set<string>();
  const add = (id: unknown): void => {
    if (typeof id === 'string' && view.has(id)) ids.add(id);
  };
  for (const scene of timeline.scenes) {
    add(scene.bg);
    add(scene.transitionIn?.id);
    for (const shot of scene.shots) {
      add(shot.template);
      add(shot.camera.move);
      for (const prop of shot.props) add(prop.ref);
      for (const beat of shot.beats) add(beat.ref);
      if (isRecord(shot.data.icons)) for (const icon of Object.values(shot.data.icons)) add(icon);
    }
  }
  for (const music of timeline.audio.music) add(music.asset);
  for (const sfx of timeline.audio.sfx) add(sfx.asset);
  for (const member of timeline.cast) add(member.char);
  for (const voice of voiceIds) add(voice);
  add(timeline.meta.palette);
  for (const font of view.ids('font')) add(font);
  return [...ids].sort();
}
