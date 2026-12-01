import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { LlmLog, projectFiles, readScript, readStoryboard, writeBrief, writeMarkdown, writeReport, writeStoryboard, writeFileAtomic, writeJsonAtomic } from '../../src/store/index.ts';
import type { LlmLogRow } from '../../src/store/index.ts';
import { goldenStoryboard, tempDirs } from '../helpers.ts';

const dirs = tempDirs();
afterAll(() => dirs.cleanup());

const row = (over: Partial<LlmLogRow> = {}): LlmLogRow => ({
  stage: 'stage',
  label: 's1',
  mode: 'STAGE',
  attempt: 1,
  model: 'bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator',
  effort: 'high',
  maxTokens: 24_000,
  stopReason: 'end_turn',
  usage: { inputTokens: 10, outputTokens: 20, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 30 },
  usd: 0.01,
  latencyMs: 5,
  requestId: 'req_1',
  cached: false,
  fellBack: false,
  ...over,
});

describe('atomic writes', () => {
  it('creates parent directories, writes the whole file and leaves no temp file', () => {
    const dir = dirs.make();
    const file = path.join(dir, 'a', 'b', 'file.json');
    writeJsonAtomic(file, { x: [1, 2] });
    expect(readFileSync(file, 'utf8')).toBe('{\n  "x": [\n    1,\n    2\n  ]\n}\n');
    writeFileAtomic(file, 'second');
    expect(readFileSync(file, 'utf8')).toBe('second');
    expect(readdirSync(path.dirname(file))).toEqual(['file.json']);
  });

  it('removes its temp file and keeps the old content when the write fails', () => {
    const dir = dirs.make();
    const file = path.join(dir, 'target');
    mkdirSync(file); // renaming a file onto a directory fails
    expect(() => writeFileAtomic(file, 'x')).toThrow();
    expect(readdirSync(dir)).toEqual(['target']);
  });
});

describe('LlmLog (llm.jsonl)', () => {
  it('writes one JSON line per call and keeps the rows of earlier runs', () => {
    const file = path.join(dirs.make(), 'llm.jsonl');
    const log = LlmLog.open(file);
    log.append(row({ label: 'script', stage: 'script', mode: 'SCRIPT' }));
    log.append(row({ label: 's1' }));
    const lines = readFileSync(file, 'utf8').trimEnd().split('\n');
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0] as string)).toMatchObject({ stage: 'script', label: 'script', mode: 'SCRIPT', attempt: 1, usage: { cacheRead: 30 }, usd: 0.01, stopReason: 'end_turn', requestId: 'req_1', cached: false });

    // a later run appends instead of truncating
    const again = LlmLog.open(file);
    again.append(row({ label: 's2' }));
    expect(readFileSync(file, 'utf8').trimEnd().split('\n').map((l) => (JSON.parse(l) as LlmLogRow).label)).toEqual(['script', 's1', 's2']);
    expect(readdirSync(path.dirname(file))).toEqual(['llm.jsonl']);
  });

  it('ignores blank lines of an existing file', () => {
    const file = path.join(dirs.make(), 'llm.jsonl');
    writeFileSync(file, `${JSON.stringify(row())}\n\n`);
    LlmLog.open(file).append(row({ label: 's9' }));
    expect(readFileSync(file, 'utf8').trimEnd().split('\n')).toHaveLength(2);
  });
});

describe('project files', () => {
  it('names the six files of a project directory', () => {
    const files = projectFiles('/videos/20261130-demo');
    expect(files).toEqual({
      dir: '/videos/20261130-demo',
      brief: '/videos/20261130-demo/brief.json',
      script: '/videos/20261130-demo/script.json',
      storyboard: '/videos/20261130-demo/storyboard.json',
      markdown: '/videos/20261130-demo/storyboard.md',
      report: '/videos/20261130-demo/report.json',
      llmLog: '/videos/20261130-demo/llm.jsonl',
    });
  });

  it('round-trips a storyboard through storyboard.json and validates it on read', () => {
    const files = projectFiles(dirs.make());
    const golden = goldenStoryboard('explainer-90s');
    writeStoryboard(files, golden);
    expect(readStoryboard(files)).toEqual(golden);
  });

  it('explains what to do when storyboard.json is missing, not JSON, or not a storyboard', () => {
    const files = projectFiles(dirs.make());
    expect(() => readStoryboard(files)).toThrow(/no storyboard at .*run the plan first/);
    writeFileSync(files.storyboard, '{ not json');
    expect(() => readStoryboard(files)).toThrow(/is not valid JSON/);
    writeFileSync(files.storyboard, '{"schema":"other"}');
    expect(() => readStoryboard(files)).toThrow(/is not a storyboard: schema/);
  });

  it('writes brief, markdown (with a trailing newline) and report atomically', () => {
    const files = projectFiles(dirs.make());
    writeBrief(files, { idea: 'x' } as never);
    writeMarkdown(files, '# Title');
    writeReport(files, { stage: 'plan', status: 'ok', diags: [], costUsd: 0.5, calls: 3 });
    expect(JSON.parse(readFileSync(files.brief, 'utf8'))).toEqual({ idea: 'x' });
    expect(readFileSync(files.markdown, 'utf8')).toBe('# Title\n');
    expect(JSON.parse(readFileSync(files.report, 'utf8'))).toEqual({ stage: 'plan', status: 'ok', diags: [], costUsd: 0.5, calls: 3 });
    expect(readdirSync(files.dir).sort()).toEqual(['brief.json', 'report.json', 'storyboard.md']);
  });

  it('reads script.json when it is there and treats a missing or broken one as absent', () => {
    const files = projectFiles(dirs.make());
    expect(readScript(files)).toBeNull();
    writeFileSync(files.script, 'garbage');
    expect(readScript(files)).toBeNull();
    writeFileSync(files.script, '{"title":"t"}');
    expect(readScript(files)).toEqual({ title: 't' });
    expect(existsSync(files.script)).toBe(true);
  });
});
