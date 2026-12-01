import { existsSync, readFileSync } from 'node:fs';
import type { LlmEffort, LlmStage, LlmStopReason, LlmUsage } from '../llm/client.ts';
import { writeFileAtomic } from './files.ts';

// llm.jsonl: one JSON line per model call (docs/design/m2-interfaces.md "Persisted files"), the ground truth for cost and cache
// behaviour: `cacheRead` > 0 on every staging call after the first proves the prompt cache works. The file only grows: a re-run,
// a revise or a refit appends, so the whole spend history of a project stays in one place.

export interface LlmLogRow {
  stage: LlmStage;
  /** The scene id ("s3") or "script". */
  label: string;
  /** What the call asked for: SCRIPT, STAGE, REWRITE or FIX. */
  mode: string;
  /** Which attempt of this stage and label this is (1 = first); a max_tokens retry repeats the attempt with a larger maxTokens. */
  attempt: number;
  model: string;
  effort: LlmEffort;
  maxTokens: number;
  stopReason: LlmStopReason;
  refusalCategory?: string;
  usage: LlmUsage;
  usd: number;
  latencyMs: number;
  requestId: string | null;
  /** Served from the replay cache: usd is 0 and nothing was sent. */
  cached: boolean;
  fellBack: boolean;
}

/** Appends rows to llm.jsonl. The file is rewritten atomically on every append (a run has tens of rows), so it is never half-written. */
export class LlmLog {
  private readonly file: string;
  private readonly lines: string[];

  private constructor(file: string, lines: string[]) {
    this.file = file;
    this.lines = lines;
  }

  /** Open the log of a project, keeping the rows of earlier runs. */
  static open(file: string): LlmLog {
    const existing = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '') : [];
    return new LlmLog(file, existing);
  }

  append(row: LlmLogRow): void {
    this.lines.push(JSON.stringify(row));
    writeFileAtomic(this.file, `${this.lines.join('\n')}\n`);
  }
}
