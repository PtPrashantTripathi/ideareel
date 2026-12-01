import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { licenseProblems } from './license.ts';
import {
  AnyManifestSchema,
  BeatActionsFileSchema,
  MOODS,
  type AnyManifest,
  type BeatAct,
  type CameraManifest,
  type CharacterManifest,
  type IconManifest,
  type Kind,
  type MusicManifest,
  type SfxManifest,
  type TemplateManifest,
  type TemplateTiming,
  type TransitionManifest,
  type VoiceManifest,
} from './manifest.ts';
import { TokensSchema, type Tokens } from './tokens.ts';

// Node-safe catalog loader. Reads packages/catalog/assets/**/*.yaml, validates every manifest with zod, checks ids, files and
// licences, and exposes a frozen, read-only CatalogView that the planner, compiler, audio and renderer packages query.
// Imports nothing internal (architecture rule); hashing uses a private stable stringify, kept identical to
// @ideareel/contracts' canonicalJson by tools/catalog-hash.test.ts.

export class CatalogError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`catalog is invalid:\n- ${problems.join('\n- ')}`);
    this.name = 'CatalogError';
    this.problems = problems;
  }
}

export function defaultAssetsDir(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets');
}

/** Sorted-key JSON (UTF-16 order), the same bytes as contracts' canonicalJson for plain data. */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((k) => record[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(record[k])}`).join(',')}}`;
}

function walkYaml(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkYaml(full));
    else if (entry.isFile() && /\.ya?ml$/.test(entry.name)) out.push(full);
  }
  return out.sort();
}

interface RawManifestFile {
  defaults?: Record<string, unknown>;
  manifests?: Record<string, unknown>[];
}

function rawManifests(doc: unknown): Record<string, unknown>[] {
  if (Array.isArray(doc)) return doc as Record<string, unknown>[];
  if (doc && typeof doc === 'object' && 'manifests' in doc) {
    const file = doc as RawManifestFile;
    return (file.manifests ?? []).map((m) => ({ ...(file.defaults ?? {}), ...m }));
  }
  return [doc as Record<string, unknown>];
}

export interface CatalogData {
  tokens: Tokens;
  beatActs: BeatAct[];
  manifests: AnyManifest[];
}

export interface Catalog extends CatalogData {
  assetsDir: string;
  /** sha256 over tokens, beat actions and every manifest (sorted by id): changes whenever anything the pipeline depends on changes. */
  hash: string;
}

/** Load and validate the catalog. Throws CatalogError listing EVERY problem found, not just the first. */
export function loadCatalog(assetsDir: string = defaultAssetsDir()): Catalog {
  const problems: string[] = [];
  let tokens: Tokens | undefined;
  let beatActs: BeatAct[] = [];
  const manifests: AnyManifest[] = [];

  for (const file of walkYaml(assetsDir)) {
    const rel = path.relative(assetsDir, file);
    let doc: unknown;
    try {
      doc = parseYaml(readFileSync(file, 'utf8'));
    } catch (e) {
      problems.push(`${rel}: YAML parse error: ${(e as Error).message}`);
      continue;
    }
    const base = path.basename(file);
    if (base === 'tokens.yaml') {
      const r = TokensSchema.safeParse(doc);
      if (r.success) tokens = r.data;
      else problems.push(...r.error.issues.map((i) => `${rel}: ${i.path.join('.')}: ${i.message}`));
    } else if (base === 'beat_actions.yaml') {
      const r = BeatActionsFileSchema.safeParse(doc);
      if (r.success) beatActs = r.data.acts;
      else problems.push(...r.error.issues.map((i) => `${rel}: ${i.path.join('.')}: ${i.message}`));
    } else {
      for (const raw of rawManifests(doc)) {
        const r = AnyManifestSchema.safeParse(raw);
        if (r.success) manifests.push(r.data);
        else problems.push(...r.error.issues.map((i) => `${rel}: ${String(raw.id ?? '?')}: ${i.path.join('.')}: ${i.message}`));
      }
    }
  }
  if (!tokens) problems.push('tokens.yaml is missing or invalid');

  // ids unique; licences allowed; referenced files exist
  const seen = new Set<string>();
  for (const m of manifests) {
    if (seen.has(m.id)) problems.push(`${m.id}: duplicate id`);
    seen.add(m.id);
    problems.push(...licenseProblems(m));
    if (m.kind === 'icon' && !existsSync(path.join(assetsDir, m.svg))) problems.push(`${m.id}: svg file not found: ${m.svg}`);
  }
  const actNames = new Set<string>();
  for (const a of beatActs) {
    if (actNames.has(a.act)) problems.push(`beat act "${a.act}" is defined twice`);
    actNames.add(a.act);
    if (a.defaultSfx && !seen.has(a.defaultSfx)) problems.push(`beat act "${a.act}": defaultSfx ${a.defaultSfx} is not in the catalog`);
  }

  // cross-references between manifests and the vocabulary
  const byId = new Map(manifests.map((m) => [m.id, m]));
  for (const m of manifests) {
    if (m.kind !== 'template') continue;
    for (const act of m.acts) if (!actNames.has(act)) problems.push(`${m.id}: unknown beat act "${act}"`);
    for (const slotName of Object.keys(m.slots)) if (!/^[a-z][a-z0-9_]*$/.test(slotName)) problems.push(`${m.id}: bad slot name "${slotName}"`);
  }
  for (const m of manifests) {
    if (m.kind === 'transition' && tokens) {
      const { minFrames, maxFrames } = tokens.transitions;
      if (m.frames !== 0 && (m.frames < minFrames || m.frames > maxFrames)) problems.push(`${m.id}: frames ${m.frames} outside ${minFrames}..${maxFrames}`);
      if ((m.frames === 0) !== (m.presentation === null)) problems.push(`${m.id}: frames 0 must pair with presentation null (and vice versa)`);
    }
    if (m.kind === 'character' && !('default' in m.variants)) problems.push(`${m.id}: needs a "default" variant`);
    if (m.kind === 'template' && m.talkingHead !== (m.actors !== undefined)) problems.push(`${m.id}: actors must be declared exactly when talkingHead is true`);
    if (m.kind === 'voice' && !m.kokoro && !m.say) problems.push(`${m.id}: needs at least one of kokoro/say`);
  }
  void byId;

  if (problems.length > 0 || !tokens) throw new CatalogError(problems);

  const sorted = [...manifests].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const data: CatalogData = { tokens, beatActs, manifests: sorted };
  const hash = createHash('sha256').update(stableStringify(data)).digest('hex');
  return { ...data, assetsDir, hash };
}

// ---------------------------------------------------------------- read-only view

export type FormatKey = 'landscape' | 'portrait';

export interface CatalogView {
  readonly hash: string;
  readonly tokens: Tokens;
  /** Valid values for Storyboard.meta.music_mood. */
  readonly moods: readonly string[];
  /** All ids of one kind, sorted. */
  ids(kind: Kind): string[];
  has(id: string, kind?: Kind): boolean;
  get(id: string): AnyManifest | undefined;
  template(id: string): TemplateManifest;
  voice(id: string): VoiceManifest;
  character(id: string): CharacterManifest;
  music(id: string): MusicManifest;
  sfx(id: string): SfxManifest;
  icon(id: string): IconManifest;
  transition(id: string): TransitionManifest;
  camera(id: string): CameraManifest;
  timing(templateId: string): TemplateTiming;
  beatAct(act: string): BeatAct;
  captionProfile(format: FormatKey): Tokens['captions'][FormatKey];
}

function expectKind<K extends Kind>(m: AnyManifest | undefined, id: string, kind: K): Extract<AnyManifest, { kind: K }> {
  if (!m) throw new Error(`catalog: unknown id "${id}"`);
  if (m.kind !== kind) throw new Error(`catalog: "${id}" is a ${m.kind}, not a ${kind}`);
  return m as Extract<AnyManifest, { kind: K }>;
}

export function catalogView(catalog: Catalog): CatalogView {
  const byId = new Map(catalog.manifests.map((m) => [m.id, m]));
  const acts = new Map(catalog.beatActs.map((a) => [a.act, a]));
  return {
    hash: catalog.hash,
    tokens: catalog.tokens,
    moods: MOODS,
    ids: (kind) => catalog.manifests.filter((m) => m.kind === kind).map((m) => m.id),
    has: (id, kind) => {
      const m = byId.get(id);
      return m !== undefined && (kind === undefined || m.kind === kind);
    },
    get: (id) => byId.get(id),
    template: (id) => expectKind(byId.get(id), id, 'template'),
    voice: (id) => expectKind(byId.get(id), id, 'voice'),
    character: (id) => expectKind(byId.get(id), id, 'character'),
    music: (id) => expectKind(byId.get(id), id, 'music'),
    sfx: (id) => expectKind(byId.get(id), id, 'sfx'),
    icon: (id) => expectKind(byId.get(id), id, 'icon'),
    transition: (id) => expectKind(byId.get(id), id, 'transition'),
    camera: (id) => expectKind(byId.get(id), id, 'camera'),
    timing: (templateId) => expectKind(byId.get(templateId), templateId, 'template').timing,
    beatAct: (act) => {
      const a = acts.get(act);
      if (!a) throw new Error(`catalog: unknown beat act "${act}"`);
      return a;
    },
    captionProfile: (format) => catalog.tokens.captions[format],
  };
}
