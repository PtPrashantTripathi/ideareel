import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { repoRootFrom } from '../src/config.ts';
import {
  REQUIRED_ENCODERS,
  REQUIRED_FILTERS,
  checkRemotionAlignment,
  formatChecks,
  parseFfmpegNames,
  parseSayVoices,
  runDoctor,
  type Check,
  type Runner,
} from '../src/doctor.ts';

const root = repoRootFrom(import.meta.url);

const FILTER_LEGEND = `Filters:
  T.. = Timeline support
  .S. = Slice threading
  ..C = Command support
  A = Audio input/output
  V = Video input/output
  N = Dynamic number and/or type of input/output
  | = Source or sink filter
`;

const filterLine = (name: string) => ` T.. ${name.padEnd(18)} A->A       Some filter description.`;
const encoderLine = (name: string) => ` V....D ${name.padEnd(18)} Some encoder description`;

describe('parseFfmpegNames', () => {
  it('reads filter names from the legacy 3-char flag format and ignores the legend', () => {
    const out = FILTER_LEGEND + [filterLine('amix'), ' .S. loudnorm           A->A       EBU R128'].join('\n');
    const names = parseFfmpegNames(out, 'filters');
    expect(names.has('amix')).toBe(true);
    expect(names.has('loudnorm')).toBe(true);
    expect(names.has('=')).toBe(false);
    expect(names.size).toBe(2);
  });

  it('reads filter names from the ffmpeg 9 two-char flag format, including multi-input and source signatures', () => {
    const out = [
      'Filters:',
      '  T.. = Timeline support',
      '  ------',
      ' TS aap               AA->A      Apply Affine Projection algorithm to first audio stream.',
      ' .. amix              N->A       Audio mixing.',
      ' .S blackdetect       V->V       Detect video intervals that are (almost) black.',
      ' .. anullsrc          |->A       Null audio source.',
      ' .. tile              V->V       Tile several successive frames together.',
    ].join('\n');
    expect([...parseFfmpegNames(out, 'filters')].sort()).toEqual(['aap', 'amix', 'anullsrc', 'blackdetect', 'tile']);
  });

  it('reads encoder names', () => {
    const out = ` V....D libx264              libx264 H.264\n A....D aac                  AAC\n S..... mov_text             MOV text`;
    const names = parseFfmpegNames(out, 'encoders');
    expect([...names].sort()).toEqual(['aac', 'libx264', 'mov_text']);
  });
});

describe('parseSayVoices', () => {
  it('extracts names including ones with spaces', () => {
    const out = [
      'Alex                en_US    # Most people recognize me by my voice.',
      'Bad News            en_US    # The light you see at the end of the tunnel is a train.',
      'Samantha            en_US    # Hello, my name is Samantha.',
      '',
    ].join('\n');
    expect(parseSayVoices(out)).toEqual(['Alex', 'Bad News', 'Samantha']);
  });
});

function fakeRunner(overrides: { missingFilter?: string; noPython?: boolean } = {}): Runner {
  const filters = FILTER_LEGEND + REQUIRED_FILTERS.filter((f) => f !== overrides.missingFilter).map(filterLine).join('\n');
  const encoders = REQUIRED_ENCODERS.map(encoderLine).join('\n');
  return async (cmd, args) => {
    if (cmd === 'pnpm') return { ok: true, stdout: '12.14.0\n', stderr: '' };
    if (cmd === 'ffmpeg' && args[0] === '-version') return { ok: true, stdout: 'ffmpeg version 9.0.2 Copyright\n', stderr: '' };
    if (cmd === 'ffmpeg' && args.includes('-filters')) return { ok: true, stdout: filters, stderr: '' };
    if (cmd === 'ffmpeg' && args.includes('-encoders')) return { ok: true, stdout: encoders, stderr: '' };
    if (cmd === 'ffprobe') return { ok: true, stdout: 'ffprobe version 9.0.2\n', stderr: '' };
    if (cmd.endsWith('python3.12')) {
      return overrides.noPython ? { ok: false, stdout: '', stderr: '', error: 'ENOENT' } : { ok: true, stdout: 'Python 3.12.15\n', stderr: '' };
    }
    if (cmd === 'say') return { ok: true, stdout: 'Alex                en_US    # hi\n', stderr: '' };
    return { ok: false, stdout: '', stderr: '', error: `unexpected command ${cmd}` };
  };
}

const byId = (checks: Check[], id: string) => checks.find((c) => c.id === id);

describe('runDoctor (fake runner)', () => {
  it('passes when everything required is present', async () => {
    const checks = await runDoctor({ root, run: fakeRunner(), env: { ANTHROPIC_API_KEY: 'sk-test-not-printed' }, home: tmpdir(), nodeVersion: '26.12.0' });
    expect(checks.filter((c) => c.required && c.status === 'fail')).toEqual([]);
    expect(byId(checks, 'node')?.status).toBe('ok');
    expect(byId(checks, 'ffmpeg.filters')?.status).toBe('ok');
    expect(byId(checks, 'python3.12')?.status).toBe('ok');
    expect(byId(checks, 'config')?.status).toBe('ok');
  });

  it('never leaks the API key value, only its presence', async () => {
    const secret = 'sk-ant-super-secret-value';
    const checks = await runDoctor({ root, run: fakeRunner(), env: { ANTHROPIC_API_KEY: secret }, home: tmpdir(), nodeVersion: '26.12.0' });
    expect(byId(checks, 'anthropic.key')?.status).toBe('ok');
    expect(JSON.stringify(checks)).not.toContain(secret);
    expect(formatChecks(checks)).not.toContain(secret);
  });

  it('warns (not fails) when the key or python are missing', async () => {
    const checks = await runDoctor({ root, run: fakeRunner({ noPython: true }), env: {}, home: tmpdir(), nodeVersion: '26.12.0' });
    expect(byId(checks, 'anthropic.key')?.status).toBe('warn');
    expect(byId(checks, 'python3.12')?.status).toBe('warn');
    expect(byId(checks, 'python3.12')?.required).toBe(false);
  });

  it('fails a required check when an ffmpeg filter is missing', async () => {
    const checks = await runDoctor({ root, run: fakeRunner({ missingFilter: 'loudnorm' }), env: {}, home: tmpdir(), nodeVersion: '26.12.0' });
    const filters = byId(checks, 'ffmpeg.filters');
    expect(filters?.status).toBe('fail');
    expect(filters?.detail).toContain('loudnorm');
    expect(filters?.required).toBe(true);
  });

  it('classifies Node versions', async () => {
    const run = fakeRunner();
    const node = async (nodeVersion: string) => byId(await runDoctor({ root, run, env: {}, home: tmpdir(), nodeVersion }), 'node')?.status;
    expect(await node('26.12.0')).toBe('ok');
    expect(await node('24.0.0')).toBe('ok');
    expect(await node('22.18.0')).toBe('warn');
    expect(await node('20.11.0')).toBe('fail');
  });
});

describe('checkRemotionAlignment', () => {
  function project(deps: Record<string, Record<string, string>>): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'ideareel-pins-'));
    for (const [pkg, d] of Object.entries(deps)) {
      mkdirSync(path.join(dir, 'packages', pkg), { recursive: true });
      writeFileSync(path.join(dir, 'packages', pkg, 'package.json'), JSON.stringify({ name: pkg, dependencies: d }));
    }
    return dir;
  }

  it('skips when no Remotion packages exist', () => {
    expect(checkRemotionAlignment(project({ a: { zod: '4.6.7' } })).status).toBe('skip');
  });

  it('passes for one exact version everywhere', () => {
    const dir = project({ renderer: { remotion: '4.0.547', '@remotion/cli': '4.0.547' }, other: { '@remotion/captions': '4.0.547' } });
    expect(checkRemotionAlignment(dir).status).toBe('ok');
  });

  it('fails on ranges and on mixed versions', () => {
    expect(checkRemotionAlignment(project({ renderer: { remotion: '^4.0.547' } })).status).toBe('fail');
    expect(checkRemotionAlignment(project({ renderer: { remotion: '4.0.547', '@remotion/cli': '4.0.546' } })).status).toBe('fail');
  });
});
