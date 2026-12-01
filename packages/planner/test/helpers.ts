import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalogView, loadCatalog, type CatalogView } from '@ideareel/catalog';
import { parseAnchors, type Storyboard } from '@ideareel/contracts';
import { assembleStoryboard, buildPlannerSchemas, parseAsk, storyboardToWire, type Brief, type PlannerSchemas, type Provenance, type SceneBodyWire, type ScriptWire } from '../src/core/index.ts';
import type { LlmRequest } from '../src/llm/client.ts';
import type { ScriptedHandler } from '../src/llm/scripted.ts';
import type { PlanOptions } from '../src/types.ts';

// Shared test helpers: temp directories that the test removes in afterAll, and a small valid model request.

export function tempDirs(): { make(prefix?: string): string; cleanup(): void } {
  const made: string[] = [];
  return {
    make: (prefix = 'ideareel-planner-test-') => {
      const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
      made.push(dir);
      return dir;
    },
    cleanup: () => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })),
  };
}

export const SAMPLE_SCHEMA: Record<string, unknown> = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false };

/** A valid request with the production cache layout: two 1h system blocks, a 5m run context and an uncached task. */
export function sampleRequest(overrides: Partial<LlmRequest> = {}): LlmRequest {
  return {
    stage: 'stage',
    label: 's1',
    system: [
      { text: 'RULES', cache: '1h' },
      { text: 'CATALOG', cache: '1h' },
    ],
    user: [
      { text: 'RUN CONTEXT', cache: '5m' },
      { text: 'STAGE s1', cache: null },
    ],
    jsonSchema: SAMPLE_SCHEMA,
    model: 'bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator',
    effort: 'high',
    maxTokens: 24_000,
    ...overrides,
  };
}

/** A promise that the test resolves by hand: holds a scripted call open to force overlap deterministically. */
export function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Let queued microtasks and I/O callbacks run (a few turns of the event loop). */
export async function settle(turns = 5): Promise<void> {
  for (let i = 0; i < turns; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}

// ---------------------------------------------------------------- the real catalog, loaded once per test file

let cached: { view: CatalogView; schemas: PlannerSchemas } | undefined;

/** The real catalog and the wire schemas generated from it (loading and building them takes a few ms, so they are shared). */
export function realCatalog(): { view: CatalogView; schemas: PlannerSchemas } {
  if (!cached) {
    const view = catalogView(loadCatalog());
    cached = { view, schemas: buildPlannerSchemas(view) };
  }
  return cached;
}

/** Fixtures shared by the whole repo: fixtures/golden/<name>/storyboard.json. */
export function goldenStoryboard(name: 'explainer-90s' | 'gallery' | 'cartoon'): Storyboard {
  const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'fixtures', 'golden', name, 'storyboard.json');
  return JSON.parse(readFileSync(file, 'utf8')) as Storyboard;
}

// ---------------------------------------------------------------- scripted models derived from storyboards

export const FIXED_NOW = (): Date => new Date('2026-11-30T12:00:00.000Z');

export const PROVENANCE: Provenance = {
  promptVersion: 'fixture',
  model: 'bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator',
  effort: 'high',
  catalogHash: 'fixture',
  schemaHash: 'fixture',
  costUsd: 0,
  createdAt: '2026-11-30T00:00:00.000Z',
};

/** A wire script and its staged scenes: what a perfect model would answer for one video. */
export interface WireFixture {
  brief: Brief;
  script: ScriptWire;
  scenes: SceneBodyWire[];
  storyboard: Storyboard;
}

/** A brief whose budget is the storyboard's own (scene count, words in total and per scene), so the storyboard fits it exactly. */
export function briefFor(storyboard: Storyboard): Brief {
  const wire = storyboardToWire(storyboard, realCatalog().view);
  const words = wire.script.scenes.map((s) => s.lines.reduce((n, l) => n + parseAnchors(l.text).words.length, 0));
  const base = parseAsk({ idea: storyboard.meta.idea, ask: storyboard.meta.ask, seconds: storyboard.meta.target_seconds });
  return { ...base, budget: { ...base.budget, sceneCount: storyboard.scenes.length, words: words.reduce((a, b) => a + b, 0), perScene: words } };
}

/** A golden storyboard as a wire fixture. */
export function wireOf(storyboard: Storyboard, brief: Brief = briefFor(storyboard)): WireFixture {
  const wire = storyboardToWire(storyboard, realCatalog().view);
  return { brief, script: wire.script, scenes: wire.scenes, storyboard };
}

/** fixtures/<name>/wire.json: a small video written for these tests that the core's validators accept without a single finding. */
export function fixtureWire(name: 'rainbow-60s'): WireFixture {
  const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', name, 'wire.json');
  const raw = JSON.parse(readFileSync(file, 'utf8')) as { idea: string; ask: string; seconds: number; script: ScriptWire; scenes: SceneBodyWire[] };
  const brief = parseAsk({ idea: raw.idea, ask: raw.ask, seconds: raw.seconds });
  const { view } = realCatalog();
  const storyboard = assembleStoryboard({ brief, script: raw.script, scenes: raw.scenes, provenance: PROVENANCE, view });
  return { brief, script: raw.script, scenes: raw.scenes, storyboard };
}

/** Handlers that answer like a perfect model: the script, and for every scene call the scene's own staging. Put overrides BEFORE them. */
export function perfectHandlers(wire: Pick<WireFixture, 'script' | 'scenes'>): ScriptedHandler[] {
  return [
    { stage: 'script', respond: { json: wire.script } },
    {
      stage: ['stage', 'repair', 'revise', 'fit'],
      respond: (req) => ({ json: wire.scenes[Number(req.label.slice(1)) - 1] }),
    },
  ];
}

export function planOptions(over: Partial<PlanOptions> & Pick<PlanOptions, 'brief' | 'llm' | 'projectDir'>): PlanOptions {
  return { view: realCatalog().view, model: 'bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator', effort: 'high', maxCostUsd: 5, concurrency: 3, now: FIXED_NOW, ...over };
}

/** The storyboard without what legitimately differs between two runs (provenance), for comparing outputs. */
export function withoutProvenance(storyboard: Storyboard): unknown {
  return { ...storyboard, meta: { ...storyboard.meta, provenance: undefined } };
}
