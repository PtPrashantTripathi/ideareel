import { describe, expect, it } from 'vitest';
import { hasAnthropicKey, loadDotEnv } from '../src/env.ts';

describe('loadDotEnv', () => {
  it('loads the file named .env in the repo root', () => {
    const seen: string[] = [];
    expect(loadDotEnv('/repo', (file) => void seen.push(file))).toBe('loaded');
    expect(seen).toEqual(['/repo/.env']);
  });

  it('tells a missing file from an unreadable one and never throws', () => {
    const missing = Object.assign(new Error('no such file'), { code: 'ENOENT' });
    const denied = Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
    expect(loadDotEnv('/repo', () => { throw missing; })).toBe('missing');
    expect(loadDotEnv('/repo', () => { throw denied; })).toBe('unreadable');
    expect(loadDotEnv('/repo', () => { throw new Error('boom'); })).toBe('unreadable');
  });
});

describe('hasAnthropicKey', () => {
  it('reports presence only, treating blank as absent', () => {
    expect(hasAnthropicKey({ ANTHROPIC_API_KEY: 'sk-test' })).toBe(true);
    expect(hasAnthropicKey({ ANTHROPIC_API_KEY: '   ' })).toBe(false);
    expect(hasAnthropicKey({})).toBe(false);
  });
});
