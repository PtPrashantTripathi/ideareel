import { SPF, type AudioPlan, type Diag, type Frame } from '@ideareel/contracts';
import type { CatalogView, MusicManifest } from '@ideareel/catalog';
import type { CompilerConfig } from './config.ts';

// AudioPlan pieces: narration gains, the single music bed, and sfx cues. Everything here is a plan (data); the audio package turns it
// into stems. Files are catalog-relative (e.g. audio/sfx.pop.wav) or the facts' pcm path; the audio package resolves them to disk.

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

/**
 * Per-line gain: level the line to `targetRmsDb` (clamped to +-maxGainDb), add the voice's own gain, then never let the line's
 * peak exceed `peakCeilingDb`. Non-finite measurements fall back to "no levelling" instead of poisoning the plan.
 */
export function narrationGainDb(facts: { rmsDb: number; peakDb: number }, voiceGainDb: number, cfg: CompilerConfig['narration']): number {
  const levelling = Number.isFinite(facts.rmsDb) ? clamp(cfg.targetRmsDb - facts.rmsDb, -cfg.maxGainDb, cfg.maxGainDb) : 0;
  const gain = levelling + voiceGainDb;
  return Number.isFinite(facts.peakDb) ? Math.min(gain, cfg.peakCeilingDb - facts.peakDb) : gain;
}

/** The lexicographically first music manifest with `mood`; falls back to the first music manifest at all (with a diag). */
export function chooseMusic(catalog: CatalogView, mood: string, diags: Diag[]): MusicManifest | undefined {
  const all = [...catalog.ids('music')].sort();
  const exact = all.find((id) => catalog.music(id).mood === mood);
  if (exact !== undefined) return catalog.music(exact);
  const fallback = all[0];
  if (fallback === undefined) {
    diags.push({ level: 'warn', code: 'MUSIC_NONE', msg: 'the catalog has no music bed; the video will have no music', ref: 'meta.music_mood' });
    return undefined;
  }
  diags.push({ level: 'warn', code: 'MUSIC_MOOD_FALLBACK', msg: `no music with mood "${mood}"; using ${fallback}`, ref: 'meta.music_mood' });
  return catalog.music(fallback);
}

export interface MusicPlanInput {
  manifest: MusicManifest;
  totalFrames: Frame;
  /** The last shot's tail: how long the bed takes to fade out. */
  lastTailFrames: Frame;
  cfg: CompilerConfig['music'];
}

/** One bed over the whole video. `loop: seamless` when the file is shorter than the video (the audio package loops it). */
export function planMusic(input: MusicPlanInput): AudioPlan['music'][number] {
  const { manifest, totalFrames, cfg } = input;
  const fileFrames = Math.round(manifest.loopSeconds * 30);
  return {
    asset: manifest.id,
    file: manifest.file,
    from: 0,
    to: totalFrames,
    gainDb: 0,
    loop: fileFrames < totalFrames ? 'seamless' : 'none',
    xfadeFrames: 0,
    fadeInFrames: Math.min(cfg.fadeInFrames, totalFrames),
    fadeOutFrames: Math.min(Math.max(cfg.fadeOutMinFrames, input.lastTailFrames), totalFrames),
    duck: true,
  };
}

export interface SfxRequest {
  frame: Frame;
  asset: string;
  /** beat = an authored sfx beat; default = the beat act's defaultSfx (reveal -> sfx.pop). */
  src: 'beat' | 'default';
}

/**
 * Turn sfx requests into cues. offset = max(0, frame * 1600 - round(onsetMs * 48)) so the sound's audible onset lands ON the beat
 * frame. The same asset requested within `sfxDedupeFrames` frames collapses into one cue (an authored beat wins over a default).
 */
export function buildSfxCues(requests: readonly SfxRequest[], catalog: CatalogView, cfg: CompilerConfig, diags: Diag[]): AudioPlan['sfx'] {
  const sorted = requests.map((r, index) => ({ r, index })).sort((a, b) => a.r.frame - b.r.frame || a.index - b.index).map((x) => x.r);
  const kept: SfxRequest[] = [];
  for (const r of sorted) {
    const twin = kept.findIndex((k) => k.asset === r.asset && Math.abs(k.frame - r.frame) <= cfg.sfxDedupeFrames);
    if (twin < 0) kept.push(r);
    else if ((kept[twin] as SfxRequest).src === 'default' && r.src === 'beat') kept[twin] = r;
  }

  const unknown = new Set<string>();
  const cues: AudioPlan['sfx'] = [];
  for (const r of kept) {
    if (!catalog.has(r.asset, 'sfx')) {
      if (!unknown.has(r.asset)) diags.push({ level: 'warn', code: 'SFX_UNKNOWN', msg: `unknown sfx "${r.asset}"; its cues are dropped`, ref: r.asset });
      unknown.add(r.asset);
      continue;
    }
    const sfx = catalog.sfx(r.asset);
    cues.push({ asset: r.asset, file: sfx.file, offset: Math.max(0, r.frame * SPF - Math.round(sfx.onsetMs * 48)), gainDb: cfg.sfxGainDb, src: r.src });
  }
  return cues.sort((a, b) => a.offset - b.offset || (a.asset < b.asset ? -1 : a.asset > b.asset ? 1 : 0));
}
