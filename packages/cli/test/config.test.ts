import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigSchema, deepMerge, loadConfig, repoRootFrom } from '../src/config.ts';

const root = repoRootFrom(import.meta.url);

describe('deepMerge', () => {
  it('merges nested plain objects and lets the override win', () => {
    expect(deepMerge({ a: { b: 1, c: 2 }, d: 3 }, { a: { c: 9 }, e: 4 })).toEqual({ a: { b: 1, c: 9 }, d: 3, e: 4 });
  });

  it('replaces arrays and scalars instead of merging them', () => {
    expect(deepMerge({ a: [1, 2], b: 'x' }, { a: [3], b: 'y' })).toEqual({ a: [3], b: 'y' });
  });

  it('skips undefined overrides', () => {
    expect(deepMerge({ a: 1 }, { a: undefined })).toEqual({ a: 1 });
    expect(deepMerge({ a: 1 }, undefined)).toEqual({ a: 1 });
  });
});

describe('loadConfig', () => {
  it('loads the committed project defaults', () => {
    const emptyHome = mkdtempSync(path.join(tmpdir(), 'ideareel-home-'));
    const { config, sources } = loadConfig({ root, home: emptyHome, env: {} });
    expect(config.llm.model).toBe('bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator');
    expect(config.llm.maxCostUsd).toBe(5);
    expect(config.llm.confirmAboveUsd).toBe(1.5);
    expect(config.duration).toMatchObject({ minS: 60, maxS: 180, defaultS: 90 });
    expect(sources).toEqual([path.join(root, 'ideareel.config.json')]);
  });

  it('applies the user-level file and env overrides in that order', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ideareel-home-'));
    mkdirSync(path.join(home, '.ideareel'));
    writeFileSync(path.join(home, '.ideareel', 'config.json'), JSON.stringify({ llm: { model: 'claude-sonnet-5-5', concurrency: 2 } }));
    const fromFile = loadConfig({ root, home, env: {} }).config;
    expect(fromFile.llm.model).toBe('claude-sonnet-5-5');
    expect(fromFile.llm.concurrency).toBe(2);
    const fromEnv = loadConfig({ root, home, env: { IDEAREEL_MODEL: 'bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator', IDEAREEL_MAX_COST: '2.5' } }).config;
    expect(fromEnv.llm.model).toBe('bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator');
    expect(fromEnv.llm.maxCostUsd).toBe(2.5);
  });

  it('rejects invalid values with a readable message', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ideareel-home-'));
    mkdirSync(path.join(home, '.ideareel'));
    writeFileSync(path.join(home, '.ideareel', 'config.json'), JSON.stringify({ duration: { minS: 200 } }));
    expect(() => loadConfig({ root, home, env: {} })).toThrow(/invalid configuration/);
    expect(() => loadConfig({ root, home, env: { IDEAREEL_MAX_COST: 'abc' } })).toThrow();
  });
});

describe('ConfigSchema', () => {
  it('requires every section', () => {
    expect(ConfigSchema.safeParse({}).success).toBe(false);
  });
});
