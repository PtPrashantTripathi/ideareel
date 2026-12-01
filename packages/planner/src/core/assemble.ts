// Assembly and its inverse. The model writes catalog references and wording; Node writes everything else: scene, shot and line ids
// (s1, s1.1, s1.1.1), the scene hint, the content hash, meta, the locked flag. The inverse (storyboardToWire) rebuilds the model's
// view of an existing storyboard for revise, restage and refit, and gives the tests a golden -> wire -> storyboard round trip.
import type { CatalogView, TemplateManifest } from '@ideareel/catalog';
import type { Beat, Cast, FitReport, Layout, Line, Scene, Shot, Storyboard } from '@ideareel/contracts';
import { hashOf } from '@ideareel/contracts/node';
import type { Brief, Calibration, LayoutWire, Provenance, SceneBodyWire, SceneContext, ScriptSceneWire, ScriptWire, ShotWire } from './types.ts';
import { countWords, cleanText, isRecord } from './util.ts';

// ---------------------------------------------------------------- layouts

/**
 * The storyboard's canonical layout: `template`, then `slots` (an optional text slot that is "" is left out, since "" is only the
 * wire's way of saying "absent"), then `actors` and `props` when they have entries. A layout of a template the catalog does not
 * know is copied as it is: assembly never validates, the validators did.
 */
function canonicalLayout(layout: LayoutWire, manifest: TemplateManifest | undefined): Layout {
  const out: Layout = { template: layout.template };
  const slots = layout.slots ?? {};
  if (!manifest) {
    if (layout.slots !== undefined) out.slots = structuredClone(layout.slots);
  } else {
    const kept: Record<string, unknown> = {};
    for (const [key, spec] of Object.entries(manifest.slots)) {
      const value = slots[key];
      if (value === undefined) continue;
      if (spec.kind === 'text') {
        if (value !== '') kept[key] = value;
      } else if (Array.isArray(value)) {
        kept[key] = value.map((item) => (spec.icon ? { text: item.text, icon: item.icon } : { text: item.text }));
      }
    }
    if (Object.keys(kept).length > 0) out.slots = kept;
  }
  if (layout.actors !== undefined && layout.actors.length > 0) out.actors = structuredClone(layout.actors);
  if (layout.props !== undefined && layout.props.length > 0) out.props = structuredClone(layout.props);
  return out;
}

/** The wire form of a storyboard layout: every slot of the template present ("" for an absent optional text slot). Without a view the layout is copied as it is. */
function wireLayout(layout: Record<string, unknown>, manifest: TemplateManifest | undefined): LayoutWire {
  const copy = structuredClone(layout) as LayoutWire & Record<string, unknown>;
  if (!manifest) return copy;
  const slots = isRecord(copy.slots) ? (copy.slots as Record<string, unknown>) : {};
  const filled: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(manifest.slots)) {
    if (spec.kind === 'text') filled[key] = typeof slots[key] === 'string' ? slots[key] : '';
    else filled[key] = Array.isArray(slots[key]) ? slots[key] : [];
  }
  const wire: LayoutWire = { template: copy.template };
  if (Object.keys(filled).length > 0) wire.slots = filled as LayoutWire['slots'];
  // talking-head layouts always list their actors and props; other templates have neither key on the wire
  if (manifest.talkingHead) {
    wire.actors = Array.isArray(copy.actors) ? copy.actors : [];
    wire.props = Array.isArray(copy.props) ? copy.props : [];
  }
  return wire;
}

// ---------------------------------------------------------------- hashing

/**
 * sha256 of the canonical scene minus everything that is not content: ids, the hash itself, the hint (derived from the lines and the
 * speaking rate) and the locked flag (a review state). Two scenes with the same words and staging hash the same wherever they sit.
 */
export function sceneHash(scene: Scene): string {
  return hashOf({
    kind: scene.kind,
    takeaway: scene.takeaway,
    bg: scene.bg,
    energy: scene.energy,
    transition_in: scene.transition_in,
    shots: scene.shots.map((shot) => ({
      layout: shot.layout,
      camera: shot.camera,
      lines: shot.lines.map((l) => ({ speaker: l.speaker, text: l.text, pause_after_ms: l.pause_after_ms })),
      beats: shot.beats,
      hold_ms: shot.hold_ms,
    })),
  });
}

// ---------------------------------------------------------------- assembly

export function assembleStoryboard(input: { brief: Brief; script: ScriptWire; scenes: SceneBodyWire[]; provenance: Provenance; view: CatalogView }): Storyboard {
  const { brief, script, scenes: bodies, provenance, view } = input;
  if (bodies.length !== script.scenes.length) {
    throw new Error(`assembleStoryboard: the script has ${script.scenes.length} scenes but ${bodies.length} staged scene bodies were given`);
  }
  const wps = brief.budget.wpm / 60;

  const scenes = script.scenes.map((planned, i): Scene => {
    const id = `s${i + 1}`;
    const body = bodies[i] as SceneBodyWire;
    const shots = body.shots.map((shot, j): Shot => {
      const shotId = `${id}.${j + 1}`;
      const manifest = view.has(shot.layout.template, 'template') ? view.template(shot.layout.template) : undefined;
      const lines = shot.lines.map((line, k): Line => ({ id: `${shotId}.${k + 1}`, speaker: line.speaker, text: line.text, pause_after_ms: line.pause_after_ms }));
      return {
        id: shotId,
        layout: canonicalLayout(shot.layout, manifest),
        camera: { move: shot.camera.move, focus: shot.camera.focus },
        lines,
        beats: structuredClone(shot.beats),
        hold_ms: shot.hold_ms,
      };
    });
    const words = shots.reduce((n, shot) => n + shot.lines.reduce((m, line) => m + countWords(line.text), 0), 0);
    const scene: Scene = {
      id,
      kind: planned.kind,
      takeaway: planned.takeaway,
      bg: planned.bg,
      energy: planned.energy,
      transition_in: planned.transition_in,
      hint: { words, seconds: Math.round(words / wps) },
      locked: false,
      hash: '',
      shots,
    };
    scene.hash = sceneHash(scene);
    return scene;
  });

  return {
    schema: 'ideareel.storyboard/1',
    meta: {
      title: script.title,
      logline: script.logline,
      style: script.style,
      music_mood: script.music_mood,
      palette: script.palette,
      idea: brief.idea,
      ask: brief.ask,
      target_seconds: brief.targetSeconds,
      provenance: { ...provenance },
    },
    cast: structuredClone(script.cast),
    scenes,
  };
}

// ---------------------------------------------------------------- the inverse

/** The wire form of a storyboard: the script the model would have written and one staged body per scene. `view` fills the wire sentinels exactly. */
export function storyboardToWire(storyboard: Storyboard, view?: CatalogView): { script: ScriptWire; scenes: SceneBodyWire[] } {
  const manifestOf = (template: string): TemplateManifest | undefined => (view?.has(template, 'template') ? view.template(template) : undefined);
  const script: ScriptWire = {
    title: storyboard.meta.title,
    logline: storyboard.meta.logline,
    style: storyboard.meta.style,
    music_mood: storyboard.meta.music_mood,
    palette: storyboard.meta.palette,
    cast: structuredClone(storyboard.cast),
    scenes: storyboard.scenes.map(
      (scene): ScriptSceneWire => ({
        kind: scene.kind,
        takeaway: scene.takeaway,
        bg: scene.bg,
        energy: scene.energy,
        lead_template: scene.shots[0]?.layout.template ?? '',
        transition_in: scene.transition_in,
        word_target: scene.shots.reduce((n, shot) => n + shot.lines.reduce((m, line) => m + countWords(line.text), 0), 0),
        visual_idea: '', // the storyboard does not keep it
        lines: scene.shots.flatMap((shot) => shot.lines.map((line) => ({ speaker: line.speaker, text: cleanText(line.text), pause_after_ms: line.pause_after_ms }))),
      }),
    ),
  };
  const scenes = storyboard.scenes.map(
    (scene): SceneBodyWire => ({
      shots: scene.shots.map(
        (shot): ShotWire => ({
          layout: wireLayout(shot.layout, manifestOf(shot.layout.template)),
          camera: { move: shot.camera.move, focus: shot.camera.focus },
          lines: shot.lines.map((line) => ({ speaker: line.speaker, text: line.text, pause_after_ms: line.pause_after_ms })),
          beats: structuredClone(shot.beats) as Beat[],
          hold_ms: shot.hold_ms,
        }),
      ),
    }),
  );
  return { script, scenes };
}

/** What the staging calls of scene `index` need to know about its surroundings, rebuilt from a stored storyboard. */
export function sceneContextFor(storyboard: Storyboard, index: number, brief: Brief): SceneContext {
  const wire = storyboardToWire(storyboard);
  const script = wire.script.scenes[index];
  if (script === undefined) throw new RangeError(`sceneContextFor: the storyboard has ${storyboard.scenes.length} scenes, there is no scene ${index}`);
  const last = (i: number): string | null => storyboard.scenes[i]?.shots.at(-1)?.layout.template ?? null;
  const lead = (i: number): string | null => storyboard.scenes[i]?.shots[0]?.layout.template ?? null;
  return { index, script, cast: wire.script.cast, brief, prevLastTemplate: index > 0 ? last(index - 1) : null, nextLeadTemplate: lead(index + 1) };
}

/**
 * Speaking rates measured by the compiler (FitReport.wpsByVoice), kept for the voices this cast uses. If none of them was measured
 * (a new voice), every positive measurement is kept: any real rate beats the profile default for the next budget.
 */
export function calibrationFromFit(fit: FitReport, cast: readonly Cast[]): Calibration {
  const voices = new Set(cast.map((c) => c.voice));
  const measured = Object.entries(fit.wpsByVoice).filter(([, wps]) => Number.isFinite(wps) && wps > 0);
  const mine = measured.filter(([voice]) => voices.has(voice));
  return { wpsByVoice: Object.fromEntries((mine.length > 0 ? mine : measured).sort(([a], [b]) => (a < b ? -1 : 1))) };
}
