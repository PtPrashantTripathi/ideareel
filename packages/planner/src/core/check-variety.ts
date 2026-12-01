// L6 variety: no template twice in a row, templates spaced as their manifests ask, backgrounds and camera moves that change.
//
// Every threshold SCALES TO THE CATALOG, because a rule the catalog cannot satisfy is noise, not quality control:
//   - "no template in consecutive shots" applies to a template only when another template could take its place mid-video
//     (the once-per-video templates, title and outro, are not substitutes);
//   - the spacing a template asks for (avoidRepeatWithin) is capped at (reusable templates - 1), the widest spacing a catalog of
//     that size can honour, and does not apply at all when nothing could replace the template;
//   - the share cap is 1.5 / reusable templates, never below 30% and never forcing fewer than two uses of one template; it does not
//     apply to a template that may repeat freely (avoidRepeatWithin 0);
//   - "at least 3 distinct backgrounds / camera moves" becomes min(3, how many the catalog has), and the camera-run rule only
//     applies when the catalog has at least two moving camera moves.
// Findings about scene-level choices (background, transition) can only be repaired by re-planning the script, so they are errors in
// validateScript and warnings in validatePlan; findings about shots are errors wherever they are found.
import type { CatalogView } from '@ideareel/catalog';
import {
  BG_RUN_MAX,
  CAMERA_RUN_MAX,
  MIN_DISTINCT_BACKGROUNDS,
  MIN_DISTINCT_CAMERAS,
  TALKING_HEAD_RUN,
  TEMPLATE_SHARE_BASE,
  TEMPLATE_SHARE_MIN_SHOTS,
  VARIETY_MIN_SCENES,
} from './constants.ts';
import type { Findings } from './findings.ts';
import type { StyleName, TemplateSpec, Vocab } from './types.ts';
import { sceneLabel } from './util.ts';

export interface ShotPos {
  /** 0-based scene index. */
  scene: number;
  /** 0-based shot index inside the scene (always 0 at the script stage, where each scene contributes its lead template). */
  shot: number;
  template: string;
  camera: string;
  focus: string;
}

export interface VarietyInput {
  out: Findings;
  view: CatalogView;
  vocab: Vocab;
  specs: Readonly<Record<string, TemplateSpec>>;
  style: StyleName;
  /** Backgrounds in scene order. */
  backgrounds: readonly string[];
  /** Shots in video order. */
  shots: readonly ShotPos[];
  /** 'script': one ShotPos per scene (its lead template), scene-level findings are errors; 'plan': real shots, scene-level findings are warnings. */
  mode: 'script' | 'plan';
}

/** Templates that may be used more than once, in catalog order. */
export const reusableTemplates = (vocab: Vocab, specs: Readonly<Record<string, TemplateSpec>>): string[] => vocab.template.filter((id) => !specs[id]?.oncePerVideo);

/** The templates that could stand in for `id` in the middle of a video. */
const substitutes = (id: string, reusable: readonly string[]): number => reusable.filter((r) => r !== id).length;

/** How far apart (in scenes) two uses of a template must be: the manifest's wish, capped at what the catalog can honour. */
export function spacingOf(spec: TemplateSpec, reusable: readonly string[]): number {
  return spec.oncePerVideo ? Number.POSITIVE_INFINITY : Math.min(spec.avoidRepeatWithin, reusable.length - 1);
}

/** "Hold" is the static camera: no zoom and no pan. */
function movingCameras(view: CatalogView, vocab: Vocab): string[] {
  return vocab.camera.filter((id) => view.camera(id).zoom !== 0 || view.camera(id).pan !== 0);
}

export function checkVariety(v: VarietyInput): void {
  const { out, vocab, specs, shots, mode } = v;
  const reusable = reusableTemplates(vocab, specs);
  const templatePath = (p: ShotPos): string => (mode === 'script' ? `scenes[${p.scene}].lead_template` : `shots[${p.shot}].layout.template`);
  const where = (p: ShotPos): string => (mode === 'script' ? sceneLabel(p.scene) : `${sceneLabel(p.scene)}.${p.shot + 1}`);

  // ---------------------------------------------------------------- templates in consecutive shots
  const repeated = new Set<string>();
  for (let i = 1; i < shots.length; i++) {
    const a = shots[i - 1] as ShotPos;
    const b = shots[i] as ShotPos;
    const spec = specs[b.template];
    if (a.template !== b.template || !spec || spec.avoidRepeatWithin < 1 || substitutes(b.template, reusable) < 1) continue;
    if (spec.talkingHead && a.focus !== b.focus) continue; // a dialogue template may repeat while the camera focus alternates; the run limit below applies
    repeated.add(String(i));
    out.error('L6_TEMPLATE_REPEAT', `${b.template} twice in a row (${where(a)} and ${where(b)}); use a different template for one of them`, { scene: sceneLabel(b.scene), path: templatePath(b), allowed: reusable.filter((r) => r !== b.template) });
  }

  // ---------------------------------------------------------------- spacing between uses
  const uses = new Map<string, { index: number; pos: ShotPos }[]>();
  shots.forEach((pos, index) => uses.set(pos.template, [...(uses.get(pos.template) ?? []), { index, pos }]));
  for (const [template, list] of uses) {
    const spec = specs[template];
    if (!spec || spec.avoidRepeatWithin < 1 || substitutes(template, reusable) < 1) continue;
    const window = spacingOf(spec, reusable);
    for (let k = 1; k < list.length; k++) {
      const first = list[k - 1] as { index: number; pos: ShotPos };
      const second = list[k] as { index: number; pos: ShotPos };
      const distance = second.pos.scene - first.pos.scene;
      const alreadyReported = second.index === first.index + 1 && repeated.has(String(second.index));
      if (distance > window || alreadyReported) continue;
      const message = spec.oncePerVideo
        ? `${template} is meant to appear once per video (used in ${where(first.pos)} and ${where(second.pos)})`
        : distance === 0
          ? `${template} appears twice in ${sceneLabel(second.pos.scene)} (${where(first.pos)} and ${where(second.pos)}); its manifest asks for more than ${spec.avoidRepeatWithin} scene${spec.avoidRepeatWithin === 1 ? '' : 's'} between uses`
          : `${template} is used again ${distance} scene${distance === 1 ? '' : 's'} after ${where(first.pos)}; its manifest asks for more than ${spec.avoidRepeatWithin} in between`;
      out.warn('L6_TEMPLATE_SPACING', message, { scene: sceneLabel(second.pos.scene), path: templatePath(second.pos), allowed: reusable.filter((r) => r !== template) });
    }
  }

  // ---------------------------------------------------------------- share of the shots
  const middle = shots.filter((p) => reusable.includes(p.template));
  if (middle.length >= TEMPLATE_SHARE_MIN_SHOTS) {
    const cap = Math.max(TEMPLATE_SHARE_BASE, Math.min(1, 1.5 / reusable.length));
    const maxUses = Math.max(2, Math.ceil(cap * middle.length));
    for (const template of reusable) {
      const mine = middle.filter((p) => p.template === template);
      // a template whose manifest says it may repeat (avoidRepeatWithin 0: the two-character dialogue, the cartoon workhorse) is not capped
      if (mine.length > maxUses && specs[template]?.avoidRepeatWithin !== 0 && substitutes(template, reusable) >= 1) {
        const last = mine[mine.length - 1] as ShotPos;
        out.warn('L6_TEMPLATE_SHARE', `${template} takes ${mine.length} of ${middle.length} shots (at most ${maxUses}); vary the templates`, { scene: sceneLabel(last.scene), path: templatePath(last), allowed: reusable.filter((r) => r !== template) });
      }
    }
  }

  // ---------------------------------------------------------------- talking heads in a row
  const limit = TALKING_HEAD_RUN[v.style === 'cartoon' ? 'cartoon' : 'explainer'];
  let run = 0;
  for (const pos of shots) {
    run = specs[pos.template]?.talkingHead ? run + 1 : 0;
    if (run === limit + 1) out.error('L6_TALKING_HEAD_RUN', `more than ${limit} talking-head shots in a row (at ${where(pos)}); cut to a data or list shot`, { scene: sceneLabel(pos.scene), path: templatePath(pos) });
  }

  // ---------------------------------------------------------------- backgrounds (a scene-level choice)
  const sceneLevel = mode === 'script' ? out.error.bind(out) : out.warn.bind(out);
  if (vocab.background.length >= 2) {
    let same = 1;
    v.backgrounds.forEach((bg, i) => {
      same = i > 0 && v.backgrounds[i - 1] === bg ? same + 1 : 1;
      if (same === BG_RUN_MAX + 1) sceneLevel('L6_BG_RUN', `${bg} is the background of ${same} scenes in a row (at most ${BG_RUN_MAX}); change it`, { scene: sceneLabel(i), path: mode === 'script' ? `scenes[${i}].bg` : 'bg', allowed: vocab.background.filter((b) => b !== bg) });
    });
  }
  if (v.backgrounds.length >= VARIETY_MIN_SCENES) {
    const needed = Math.min(MIN_DISTINCT_BACKGROUNDS, vocab.background.length);
    const distinct = new Set(v.backgrounds).size;
    if (distinct < needed) sceneLevel('L6_BG_VARIETY', `${distinct} distinct background${distinct === 1 ? '' : 's'} in ${v.backgrounds.length} scenes; use at least ${needed}`, { path: mode === 'script' ? 'scenes' : undefined, allowed: vocab.background });
  }

  // ---------------------------------------------------------------- camera moves (staging only: the script does not plan them)
  if (mode === 'script') return;
  const moving = movingCameras(v.view, vocab);
  if (moving.length >= 2) {
    let same = 1;
    shots.forEach((pos, i) => {
      same = i > 0 && shots[i - 1]?.camera === pos.camera && moving.includes(pos.camera) ? same + 1 : 1;
      if (same === CAMERA_RUN_MAX + 1) out.warn('L6_CAMERA_RUN', `${pos.camera} is the camera move of ${same} shots in a row (at most ${CAMERA_RUN_MAX}); vary it`, { scene: sceneLabel(pos.scene), path: `shots[${pos.shot}].camera.move`, allowed: vocab.camera.filter((c) => c !== pos.camera) });
    });
  }
  const neededMoves = Math.min(MIN_DISTINCT_CAMERAS, vocab.camera.length);
  const usedMoves = new Set(shots.map((p) => p.camera)).size;
  if (shots.length >= VARIETY_MIN_SCENES && usedMoves < neededMoves) {
    out.warn('L6_CAMERA_VARIETY', `${usedMoves} distinct camera move${usedMoves === 1 ? '' : 's'} in ${shots.length} shots; use at least ${neededMoves}`, { allowed: vocab.camera });
  }
}
