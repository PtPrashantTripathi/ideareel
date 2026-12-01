import { homedir } from 'node:os';
import path from 'node:path';
import { catalogView, loadCatalog, type Catalog, type CatalogView } from '@ideareel/catalog';
import type { Diag } from '@ideareel/contracts';
import { loadConfig, repoRootFrom, type Config } from './config.ts';

// Shared per-invocation context: where the repo is, the validated configuration and (lazily) the catalog.
// The CLI is the only package that reads process.env; it hands plain values down to the others.

export interface Context {
  repoRoot: string;
  /** Per-user state (Kokoro venv, model cache, voice.lock.json): ~/.ideareel, or $IDEAREEL_HOME. */
  home: string;
  config: Config;
  json: boolean;
  catalog(): Catalog;
  view(): CatalogView;
  /** Print a human line (suppressed in --json mode, where only JSON-lines events go to stdout). */
  say(line: string): void;
  /** Emit a machine-readable event (printed only in --json mode). */
  event(e: Record<string, unknown>): void;
}

export function makeContext(opts: { json?: boolean | undefined }): Context {
  const repoRoot = repoRootFrom();
  const { config } = loadConfig({ root: repoRoot });
  let catalog: Catalog | undefined;
  const json = opts.json === true;
  return {
    repoRoot,
    home: process.env.IDEAREEL_HOME ?? path.join(homedir(), '.ideareel'),
    config,
    json,
    catalog: () => (catalog ??= loadCatalog()),
    view: () => catalogView((catalog ??= loadCatalog())),
    say: (line) => {
      if (!json) console.log(line);
    },
    event: (e) => {
      if (json) console.log(JSON.stringify(e));
    },
  };
}

const ORDER: Record<Diag['level'], number> = { error: 0, warn: 1, info: 2 };

/** One line per diagnostic, errors first. */
export function formatDiags(diags: readonly Diag[]): string[] {
  return [...diags]
    .sort((a, b) => ORDER[a.level] - ORDER[b.level])
    .map((d) => `${d.level.toUpperCase().padEnd(5)} ${d.code}${d.ref ? ` [${d.ref}]` : ''}: ${d.msg}`);
}
