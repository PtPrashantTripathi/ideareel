# M2 interfaces: the planner package, split into a deterministic core and the LLM-facing part

Written 2026-11-30 for the two agents that build `packages/planner` in parallel. Read this together with
`docs/design/01-planner-storyboard.md` (the planner design; where it disagrees with this file or with the code in `packages/contracts`,
this file and the code win: the integrator already reconciled them in `docs/design/04-integration.md` and `docs/DECISIONS.md`).

## Ground rules (both agents)

- Work ONLY in your own directories (below). Do not edit `packages/contracts`, `packages/catalog`, `packages/cli`, `packages/renderer`, root config
  or docs. If you need a change there, put it under "sharedFileChangesNeeded" in your final report and work around it locally.
- No network, no installs (`pnpm add/install`), no downloads, no git commands, no API calls, no spawning Chrome. `@anthropic-ai/sdk` is NOT installed
  and must not be imported by any file that the unit tests import (see the live client below).
- Node runs `.ts` directly: `import type` for types, explicit `.ts` extensions in relative imports, no enums/namespaces/parameter properties
  (`erasableSyntaxOnly`), strict TypeScript 6, ESM. Vitest 5, fast-check 4.11, zod 4.6.7 (the only zod in the repo).
- Packages may only import `@ideareel/catalog` (root export; the planner is Node-only, so the loader side is fine) and `@ideareel/contracts` (`.`, `./node`, `./validate`).
- Verify with: `pnpm typecheck`, `pnpm exec eslint packages/planner`, `pnpm vitest run --project unit packages/planner`. Do not leave failing tests.
  The whole repo's `pnpm verify` must stay green when you finish (other agents are editing other packages; if a failure is clearly not yours, say so).
- Unit tests never touch the network, ffmpeg, Chrome or the clock-dependent state; use temp dirs (`fs.mkdtempSync(os.tmpdir() ...)`) for anything written.
- Code style: match the surrounding repo (see `packages/compiler`, `packages/audio`): short header comment per file saying what it is for, pure functions where possible,
  comments that explain WHY, no dead code, no TODO litter, errors with actionable messages.

## Directory ownership

```
packages/planner/
  package.json                      (done: deps are @ideareel/catalog, @ideareel/contracts, zod)
  src/index.ts                      LLM agent owns; it re-exports `./core/index.ts` and its own public API
  src/core/**                       CORE agent   (pure, deterministic, no IO except where stated; no Anthropic code)
  src/core/READY                    CORE agent creates this empty file as its LAST action (after tests, typecheck and lint are green)
  src/llm/**, src/prompts/**, src/stages/**, src/store/**, src/plan.ts, src/repair.ts, src/fit.ts, src/revise.ts   LLM agent
  test/core/**                      CORE agent
  test/llm/**, test/stages/**, test/e2e/**   LLM agent
  fixtures/                         LLM agent (few-shots, scripted/replay response fixtures)
```

## 1. Shared vocabulary

```ts
// Diagnostics: contracts' Diag { level: 'info'|'warn'|'error'; code: string; msg: string; ref?: string } plus structure for repair prompts.
interface PlannerDiag extends Diag {
  /** JSON path inside the wire object, e.g. "shots[1].beats[2].at" */
  path?: string;
  /** scene id/position the finding belongs to, e.g. "s3" (script findings use "script.scenes[2]" in path) */
  scene?: string;
  /** closed vocabulary the model may choose from (shown to the model in repair prompts; at most ~20 entries, nearest-first) */
  allowed?: string[];
}

type StyleName = 'explainer' | 'cartoon' | 'mixed';
type ToneName = 'neutral' | 'funny' | 'serious' | 'simple';

interface WordBudget {
  profile: 'explainer' | 'technical' | 'cartoon';
  wpm: number;              // 140 explainer, 125 technical, 150 cartoon, or the calibrated median
  sceneCount: number;       // clamp(round(T/10), 6, 18)
  lineCount: number;
  words: number;            // W = round((T - overhead) * wpm / 60)
  perScene: number[];       // word_target per scene (hook about 25, outro about 20, the rest even)
}

interface Brief {
  idea: string;
  ask: string;              // the user's own words about length/style, or ''
  targetSeconds: number;    // rounded to 5 s, clamped to [60, 180]
  durationSource: 'flag' | 'explicit' | 'keyword' | 'default';
  clamped: boolean;         // the ask was outside 60-180 s (the CLI prints "minimum is 60 s")
  style: StyleName;
  styleSource: 'flag' | 'parsed' | 'default';
  tone: ToneName;
  budget: WordBudget;
}

interface Calibration { wpsByVoice: Record<string, number> }   // measured words per second per voice id (from FitReport.wpsByVoice)

interface Provenance {      // exactly the shape of Storyboard.meta.provenance in @ideareel/contracts
  promptVersion: string; model: string; effort: string; catalogHash: string; schemaHash: string; costUsd: number; createdAt: string;
}
```

Wire types (what the MODEL produces; zod schemas + inferred TS types, generated from the catalog by `buildPlannerSchemas`). Every field is required (no optional,
no null: use '' / [] / 0 / 'none' sentinels). They are close to the final `Storyboard` types on purpose:

```ts
interface ScriptWire {
  title: string; logline: string; style: StyleName; music_mood: string /* enum: catalog moods */; palette: string /* enum: pal.* ids */;
  cast: { id: string; name: string; role: 'narrator' | 'actor'; char: string /* enum: catalog character ids | 'none' */; variant: string; voice: string /* enum: voice ids */ }[];
  scenes: ScriptSceneWire[];
}
interface ScriptSceneWire {
  kind: 'hook' | 'explain' | 'data' | 'story' | 'dialogue' | 'recap' | 'outro';
  takeaway: string; bg: string /* enum */; energy: 'low' | 'mid' | 'high';
  lead_template: string /* enum: template ids */; transition_in: string /* enum */;
  word_target: number; visual_idea: string;   // <= 160 chars
  lines: { speaker: string /* cast id */; text: string /* no markers */; pause_after_ms: 0 | 250 | 500 | 800 | 1200 }[];   // 2-4 lines
}
interface SceneBodyWire {            // stage 2: the staging of ONE scene
  shots: {
    layout: LayoutWire;              // discriminated on `template`, one branch per catalog template (see below)
    camera: { move: string /* enum */; focus: string /* a beat target of the layout, or 'full' */ };
    lines: { speaker: string; text: string /* with {#a1}.. markers */; pause_after_ms: 0 | 250 | 500 | 800 | 1200 }[];
    beats: BeatWire[];               // the contracts' Beat shapes (reveal, emphasize, pose, expr, look, emote, point, sfx, camera), anchors a1..a8 / start / end
    hold_ms: 0 | 1000 | 2000 | 3000;
  }[];                               // 1-4 shots
}
```

`LayoutWire` per template `T` (generated from `TemplateManifest.slots`; it must be exactly what `@ideareel/contracts` `flattenLayout()` and `validateStoryboard()` accept):
`{ template: 'tpl.bullets', slots: { title: string, items: { text: string, icon: string /* icon id enum */ }[] }, props: [] }`,
`{ template: 'tpl.title', slots: { title: string, subtitle: string }, actors: [] }` and so on: one `slots` key per manifest slot (a `text` slot is a string, an `items`
slot an array of `{ text, icon? }` where `icon` exists only when the slot's `icon` flag is true; an `optional` text slot is still required on the wire, "" meaning absent),
plus `actors: []` for talking-head templates and `props: []` where the golden storyboard has them (look at `fixtures/golden/explainer-90s/storyboard.json` and the manifests
under `packages/catalog/assets/templates/`). Slot limits (maxChars, item counts) come from the manifests and are NOT grammar-enforced; the validators enforce them
and the digest shows them to the model. The planner uses the minimum over both formats (the catalog's limits are already format-independent).

## 2. CORE API (packages/planner/src/core/index.ts exports exactly these, plus whatever else the core agent finds useful)

```ts
// brief
parseAsk(input: { idea: string; ask?: string; seconds?: number; style?: StyleName }, calibration?: Calibration): Brief   // docs/design/01 algorithm A + B; flags beat parsing
wordBudget(input: { targetSeconds: number; style: StyleName; tone?: ToneName; profile?: WordBudget['profile'] }, calibration?: Calibration): WordBudget

// schemas, digest, lint
buildPlannerSchemas(view: CatalogView): PlannerSchemas
interface PlannerSchemas {
  script: z.ZodType<ScriptWire>;
  scene: z.ZodType<SceneBodyWire>;
  scriptJsonSchema: Record<string, unknown>;   // the wire JSON Schema (draft 2020-12 as produced by z.toJSONSchema with shared $defs); what goes in output_config.format
  sceneJsonSchema: Record<string, unknown>;
  schemaHash: string;                          // sha256 over both JSON schemas (canonical JSON)
  digestHash: string;
  digest: { light: string; full: string };     // compact catalog menus for the prompts (docs/design/01 section 4); `light` for the script stage, `full` for staging
  templateSpecs: Record<string, TemplateSpec>; // per template: slots with limits, beat targets, acts, family, talkingHead, avoidRepeatWithin, timing
}
lintSchema(jsonSchema: Record<string, unknown>): { ok: boolean; problems: string[]; stats: { optionalProps: number; anyOfSites: number; enumValues: number; bytes: number } }

// parsing model output (JSON text -> typed value + diagnostics); never throws
parseScriptJson(text: string, schemas: PlannerSchemas): { value: ScriptWire | null; diags: PlannerDiag[] }
parseSceneJson(text: string, schemas: PlannerSchemas): { value: SceneBodyWire | null; diags: PlannerDiag[] }
//   strips a ```json fence if present, JSON.parse, normalizes ids case-insensitively against the catalog (trim, lowercase) BEFORE zod, then zod safeParse;
//   every zod issue becomes a PlannerDiag with a JSON path and, for enums, the nearest allowed ids.

// validation (layers per docs/design/01 section D; L1 = parse, L2-L5 reuse contracts where possible)
validateScript(script: ScriptWire, brief: Brief, view: CatalogView): PlannerDiag[]
validateSceneBody(body: SceneBodyWire, ctx: SceneContext, view: CatalogView): PlannerDiag[]
validatePlan(storyboard: Storyboard, brief: Brief, view: CatalogView): PlannerDiag[]    // whole-video: contracts' validateStoryboard + L5 totals + L6 variety + L7 cast/voice + L8 text hygiene
interface SceneContext {
  index: number;                    // 0-based position
  script: ScriptSceneWire;          // the scene as planned in stage 1 (script lock: lines must equal these lines after marker stripping)
  cast: ScriptWire['cast'];
  brief: Brief;
  prevLastTemplate: string | null;  // template of the previous scene's last shot
  nextLeadTemplate: string | null;
}

// deterministic repairs: idempotent, return what they changed
autofixScript(script: ScriptWire, view: CatalogView): { script: ScriptWire; fixes: string[] }
autofixScene(body: SceneBodyWire, ctx: SceneContext, view: CatalogView): { body: SceneBodyWire; fixes: string[] }
//   id case/whitespace, snap an id to the unique nearest within edit distance 2, clamp pause/hold to allowed values, strip unused markers,
//   restore script lines that differ only by whitespace/markers, stable-sort beats by anchor order

// assembly and rendering
assembleStoryboard(input: { brief: Brief; script: ScriptWire; scenes: SceneBodyWire[]; provenance: Provenance; view: CatalogView }): Storyboard
//   Node assigns ids s1, s1.1, s1.1.1; scene.hint {words, seconds}; scene.hash = sha256 of the canonical scene minus ids/hash; locked=false; meta from brief+script
sceneHash(scene: Scene): string
renderStoryboardMarkdown(storyboard: Storyboard, opts?: { diags?: PlannerDiag[]; fit?: FitReport }): string   // storyboard.md, docs/design/01 section 9
formatRepairErrors(diags: PlannerDiag[]): string   // the exact text the repair prompt shows: "[E4 shots[1].beats[2].at] undefined anchor a7; allowed: a1, a2, a3"

// the inverse of assembly: used by revise/restage/refit to rebuild model context from an existing storyboard.json, and by tests (golden -> wire)
storyboardToWire(storyboard: Storyboard): { script: ScriptWire; scenes: SceneBodyWire[] }
sceneContextFor(storyboard: Storyboard, index: number, brief: Brief): SceneContext
calibrationFromFit(fit: FitReport, cast: Storyboard['cast']): Calibration     // wps per voice id from FitReport.wpsByVoice
```

Behavioural requirements for the core (acceptance, all as unit tests): the golden storyboard (`fixtures/golden/explainer-90s/storyboard.json`) validates with `validatePlan` (no errors);
a ScriptWire and SceneBodyWire[] derived from it (write a converter in the tests) round-trip: parse -> validate -> assemble gives back an equivalent Storyboard that passes
`validateStoryboard`; `lintSchema` passes for the real catalog AND for a synthetic catalog 4x the size (more templates/icons/props/sfx; build it in the tests from the real one);
mutation tests (flip id case, duplicate or delete a marker, undefined anchor, oversize slot, unknown cast member, same template three times in a row, no beats) each raise
a specific code and `autofix*` is idempotent; `parseAsk` table tests with 50+ phrases; digest snapshot with a token-budget assertion (chars/3.2 under 8,000 for the full digest
of the real catalog).

## 3. LLM-FACING API (what the CLI wires; the LLM agent owns it)

```ts
// the client seam (docs/design/01 "Testability seam")
interface LlmRequest {
  stage: 'script' | 'stage' | 'repair' | 'revise' | 'fit';
  /** stable label for logs and replay matching, e.g. "s3" or "script" */
  label: string;
  system: { text: string; cache: '1h' | '5m' | null }[];       // cache markers: a breakpoint AFTER this block when non-null
  user: { text: string; cache: '1h' | '5m' | null }[];
  jsonSchema: Record<string, unknown>;                          // output_config.format schema (identical on every call of a route)
  model: string; effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max'; maxTokens: number;
}
interface LlmUsage { inputTokens: number; outputTokens: number; cacheWrite5m: number; cacheWrite1h: number; cacheRead: number }
interface LlmResponse {
  /** the JSON text of the structured output ('' when stopReason is not 'end_turn') */
  text: string;
  stopReason: 'end_turn' | 'max_tokens' | 'refusal' | 'error';
  refusalCategory?: string;
  usage: LlmUsage; usd: number; latencyMs: number; requestId: string | null; cached: boolean /* served from the replay cache */;
  /** true when the client already retried on a fallback model */
  fellBack: boolean;
}
interface LlmClient { readonly id: string; call(req: LlmRequest, signal?: AbortSignal): Promise<LlmResponse> }

// factories (no SDK import in the module that the unit tests load)
createReplayClient(opts: { cacheDir: string; strict: boolean; inner?: LlmClient }): LlmClient   // sha256(promptVersion, model, effort, schemaHash, canonical request) -> <cacheDir>/llm/<sha>.json; inner = live client when recording
createScriptedClient(handlers: ScriptedHandler[]): LlmClient                                         // tests: respond by stage/label/predicate, record calls
createLiveClient(opts: { apiKey: string; fallbacks: 'off' | 'default'; maxRetries?: number }): Promise<LlmClient>   // dynamic `await import('@anthropic-ai/sdk')` inside; see "live client" below
estimateCostUsd(usage: LlmUsage, model: string): number                                               // pricing table with the date it was checked (Opus 5.5: $4/$20 per MTok, 5m write $5, 1h write $8, read $0.20; Sonnet 5.5: half)

// the planner
interface PlanOptions {
  brief: Brief; view: CatalogView; llm: LlmClient;
  projectDir: string;                                // videos/<slug>/ : brief.json, script.json, storyboard.json, storyboard.md, report.json, llm.jsonl are written here
  model: string; effort: LlmRequest['effort'];
  maxCostUsd: number;                                // hard cap: abort with CostCapError before a call that would exceed it
  concurrency: number;                               // staging fan-out (default 3 or 4)
  stopAfter?: 'script' | 'stage';
  onEvent?: (e: PlanEvent) => void;
  signal?: AbortSignal;
}
interface PlanResult { storyboard: Storyboard | null; status: 'ok' | 'needs_attention' | 'stopped' | 'failed'; diags: PlannerDiag[]; costUsd: number; calls: number }
plan(opts: PlanOptions): Promise<PlanResult>          // S1 script -> S2 staging (scene 1 first, wait for its first stream/response, then the rest at `concurrency`) -> assemble -> validate -> autofix -> scoped repair (max 2 per scene) -> writes files
revise(opts: PlanOptions & { instruction: string; scene: string /* "s3" or "3" */; force?: boolean }): Promise<PlanResult>   // REWRITE one scene, revalidate its neighbours
restage(opts: PlanOptions & { scene: string }): Promise<PlanResult>
refit(opts: PlanOptions & { fit: FitReport }): Promise<PlanResult>    // docs/design/01 algorithm F: only offending scenes, only unlocked, max 2 loops are the CALLER's loop; this does one pass
class CostCapError extends Error {}   class RefusalError extends Error { category: string; scene: string | null }   class PlanFailedError extends Error {}
type PlanEvent =
  | { event: 'plan'; stage: 'brief' | 'script' | 'stage' | 'assemble' | 'validate' | 'repair' | 'fit'; status: 'start' | 'done'; scene?: string; detail?: string }
  | { event: 'cost'; usd: number; calls: number; cacheReadTokens: number }
  | { event: 'diag'; level: 'info' | 'warn' | 'error'; code: string; msg: string; ref?: string };
```

Live client: write `src/llm/live.ts` against the SDK's documented surface WITHOUT importing its types statically (the package is not installed in this session); use a
minimal local structural interface for the pieces you call, and load the SDK inside `createLiveClient` with a NON-LITERAL specifier (`const spec = '@anthropic-ai/sdk'; await import(spec)`)
so `tsc` does not try to resolve it until the owner installs it (then the main session replaces this with a typed static import). Keep it small and obviously correct
(stream, `finalMessage()`, branch on `stop_reason` first, usage mapping incl. cache fields, `output_config.format = { type: 'json_schema', schema }`, `output_config.effort`,
`cache_control: { type: 'ephemeral', ttl }` on the marked blocks, thinking omitted). It must not run in any unit test; a `test/live/` test guarded by `IDEAREEL_LIVE=1` may exist.
The owner installs the SDK later and the live path is verified then; say so plainly in your report.

Prompts: `src/prompts/` holds the frozen system text (versioned `PROMPT_VERSION`), two few-shot scene examples and the user-message builders (run_context, scene_task) from
docs/design/01 sections 3, 5, 6. Few-shot JSON is asserted to validate against the schemas in a test. Do not tell the model to "double-check"; no reasoning fields.

Persisted files per project (written by `plan`): `brief.json`, `script.json`, `storyboard.json`, `storyboard.md`, `report.json` ({stage:'plan', status, diags}),
`llm.jsonl` (one JSON line per call: stage, label, attempt, usage, usd, stopReason, latency, requestId, cached). Write atomically (temp + rename).

## 4. CLI JSON-lines events (the CLI agent is the main session; web page and scripts parse these)

One JSON object per line on stdout with `--json`; human text goes to stdout only without `--json`. Existing events: `created`, `validate`, `status`, `line`, `voice`, `compile`, `check`,
`progress` ({label, pct}), `render`, `qa`, `setup`. New: `plan` / `cost` / `diag` as above, plus `{ event: 'review', project, storyboard, markdown, seconds, targetSeconds, costUsd, status }`
when `make` stops at the review gate, and a final `{ event: 'exit', code }` from every command.
