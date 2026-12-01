# CLAUDE.md - working in this repo

ideareel turns an idea into a 60-180 s 2D animated video (explainers + character cartoons, 16:9 and 9:16).
Read `docs/DECISIONS.md` (settled decisions) and `docs/design/` (full specs) before changing architecture.

## Commands

```bash
pnpm ideareel doctor          # read-only environment checks
pnpm verify                   # catalog:build + typecheck + lint + unit tests + size gate. Run before any commit.
pnpm test                     # unit tier: no browser, no network, no API (< 60 s)
pnpm test:render              # needs Chrome; serial; minutes
pnpm test:live                # IDEAREEL_LIVE=1 only; spends money; never part of verify
```

## Package boundaries (enforced by `tools/boundaries.test.ts` and eslint)

`catalog` imports nothing internal -> `contracts` -> `planner` / `audio` / `compiler` (never each other) ->
`renderer` -> `cli` / `web`. `remotion`, `react`, `@fontsource/*` ONLY in `packages/renderer`.
`@anthropic-ai/sdk` ONLY in `packages/planner`. ONLY `packages/cli` reads `process.env`.
The two renderer-agnostic contracts (Storyboard, ResolvedTimeline) live in `packages/contracts`.

## Rules that are easy to break

- **Frame purity** (renderer): a frame is a pure function of its frame number. No `Math.random`, `Date`,
  timers, `fetch`, CSS transitions/animations; use `useCurrentFrame()`, `interpolate`, `spring`, seeded `random()`.
- **No build step**: Node runs the `.ts` sources directly (type stripping). Use `import type`, explicit `.ts`
  extensions in relative imports, no enums/namespaces/parameter properties (`erasableSyntaxOnly`).
- **Time is integers**: 30 fps frames, 48 kHz samples, 1600 samples per frame. Beat frames are final after the
  compiler (the visual lead is applied once, in the compiler).
- **Claude never writes code at generation time**: only constrained JSON referencing catalog ids.
- **Secrets**: never read, print or log `.env` or `ANTHROPIC_API_KEY`. `doctor` reports presence only.
  The template is `env.example` (no leading dot: the assistant's permission settings block writing `.env*`).
- **Pins**: `remotion` and every `@remotion/*` exact-pinned to one version; one `zod` version repo-wide.
- **Downloads/installs/spend need the owner's explicit approval** (pnpm install, Chrome, Kokoro venv + weights,
  paid API calls). Setup commands print what/why/size and ask first.
- **Commits** only when the owner asks; local repo only, no remote. Commit messages end with the Co-Authored-By trailer.

## Sandbox notes (Claude Code on this machine)

- `git init` / anything writing `.git/config` or `.git/hooks` fails inside the sandbox; run those outside it (with approval).
- Commands cannot read `.env*` files; the CLI must degrade gracefully (warn) when it cannot.
- Local port binding (render server, Studio, web page) needs `sandbox.network.allowLocalBinding` or an unsandboxed run, and
  Chrome must run unsandboxed: every render/Studio/spike command that starts a browser is run with the sandbox disabled (the owner approves each).
- macOS `say` (the dev voice) exits 0 with an empty file inside the sandbox; `ideareel voice --engine say` therefore runs unsandboxed too. The
  `fake` engine (`--engine fake`) is pure and works anywhere.
- Never start background load with `$!` lists in zsh (`kill $pids` does not word-split); kill explicit PIDs.
- Render browser: Remotion's pinned Chrome Headless Shell (default; ~9x faster than the installed Chrome in SP2). Installed Chrome is a fallback only.
  Always pass `colorSpace: 'bt709'` to `renderMedia` (otherwise JPEG capture yields full-range yuvj420p).
- The default npm cache gives EPERM; use pnpm (its store and cache are project-local via `pnpm-workspace.yaml`) or
  `npm ... --cache "$TMPDIR/npm-cache"`.
- zsh does not word-split unquoted variables: write `--store-dir "$PWD/.pnpm-store"`, never `$FLAGS` holding two words.
- TypeScript is pinned to 6.0.3 because typescript-eslint does not support TypeScript 7 yet (see `docs/DECISIONS.md`).
- The `Write`/`Edit` tools refuse `.env*` paths, hence `env.example`.

## Logging discipline

Every spike has a script under `spikes/`, explicit pass/fail numbers, a fallback and a dated result in
`docs/SPIKES.md`. A failed spike updates `docs/DECISIONS.md` BEFORE any dependent code is written.
