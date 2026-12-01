import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bodyJson, createHarness, errorCodeOf, makeProject, removeTempDirs, request, type Harness } from './helpers.ts';

// The command whitelist of POST /api/runs: the argv is built by the server from validated fields, exactly as in the table of
// docs/design/m2b-web.md, and nothing in a request can add a flag, a command, or a shell.

const SLUG = '20261130-demo';
let h: Harness;

beforeEach(() => {
  h = createHarness();
  makeProject(h.root, SLUG);
});
afterEach(() => {
  h.app.dispose();
  removeTempDirs();
});

/** Posts a run and returns what the fake spawn received (undefined when the request was refused). The process is ended at once so it does not count against the limit of two runs. */
async function run(body: unknown): Promise<{ status: number; argv: string[] | undefined }> {
  const before = h.calls.length;
  const res = await h.post('/api/runs', body);
  const call = h.calls[before];
  await call?.child.exit(0);
  return { status: res.status, argv: call === undefined ? undefined : call.args.slice(1) };
}

async function refused(body: unknown): Promise<{ status: number; code: string }> {
  const before = h.calls.length;
  const res = await h.post('/api/runs', body);
  expect(h.calls.length, `a process was started for ${JSON.stringify(body)}`).toBe(before);
  return { status: res.status, code: errorCodeOf(res) };
}

describe('argv per command (the table of the design document)', () => {
  it('make: the idea first, then the options in table order, then --json', async () => {
    expect(await run({ command: 'make', args: { idea: 'how a bill becomes law' } })).toEqual({ status: 202, argv: ['make', 'how a bill becomes law', '--json'] });
  });

  it('make with every option', async () => {
    const { status, argv } = await run({
      command: 'make',
      args: { idea: 'why the sky is blue', seconds: 120, style: 'cartoon', formats: '9:16', engine: 'kokoro', slug: 'sky-blue', maxCost: 2.5, yes: true, render: true },
    });
    expect(status).toBe(202);
    expect(argv).toEqual(['make', 'why the sky is blue', '--seconds', '120', '--style', 'cartoon', '--formats', '9:16', '--engine', 'kokoro', '--slug', 'sky-blue', '--max-cost', '2.5', '--yes', '--render', '--json']);
  });

  it('make: yes only approves the spend and render only continues past the review gate: each is its own flag', async () => {
    expect((await run({ command: 'make', args: { idea: 'x', yes: true } })).argv).toEqual(['make', 'x', '--yes', '--json']);
    expect((await run({ command: 'make', args: { idea: 'x', render: true } })).argv).toEqual(['make', 'x', '--render', '--json']);
    expect((await run({ command: 'make', args: { idea: 'x', yes: true, render: true } })).argv).toEqual(['make', 'x', '--yes', '--render', '--json']);
  });

  it('make: a false flag is simply absent', async () => {
    expect((await run({ command: 'make', args: { idea: 'x', yes: false, render: false } })).argv).toEqual(['make', 'x', '--json']);
  });

  it('puts options in table order whatever order the request lists them in', async () => {
    const reversed = { render: true, yes: true, maxCost: 1, slug: 's', engine: 'say', formats: 'both', style: 'mixed', seconds: 60, idea: 'x' };
    expect((await run({ command: 'make', args: reversed })).argv).toEqual(['make', 'x', '--seconds', '60', '--style', 'mixed', '--formats', 'both', '--engine', 'say', '--slug', 's', '--max-cost', '1', '--yes', '--render', '--json']);
  });

  it('plan: no yes, no render, but stopAfter', async () => {
    const { status, argv } = await run({ command: 'plan', args: { idea: 'x', seconds: 60, style: 'mixed', slug: 'abc', stopAfter: 'script' } });
    expect(status).toBe(202);
    expect(argv).toEqual(['plan', 'x', '--seconds', '60', '--style', 'mixed', '--slug', 'abc', '--stop-after', 'script', '--json']);
    expect((await run({ command: 'plan', args: { idea: 'x', stopAfter: 'stage' } })).argv).toEqual(['plan', 'x', '--stop-after', 'stage', '--json']);
    expect((await run({ command: 'plan', args: { idea: 'x' } })).argv).toEqual(['plan', 'x', '--json']);
  });

  it.each(['validate', 'compile', 'qa', 'status'])('%s: -p <project> --json', async (command) => {
    expect(await run({ command, project: SLUG })).toEqual({ status: 202, argv: [command, '-p', SLUG, '--json'] });
    expect((await run({ command, project: SLUG, args: {} })).argv).toEqual([command, '-p', SLUG, '--json']);
  });

  it('voice: the engine is optional', async () => {
    expect((await run({ command: 'voice', project: SLUG })).argv).toEqual(['voice', '-p', SLUG, '--json']);
    for (const engine of ['say', 'kokoro', 'fake']) {
      expect((await run({ command: 'voice', project: SLUG, args: { engine } })).argv).toEqual(['voice', '-p', SLUG, '--engine', engine, '--json']);
    }
  });

  it('check: formats are optional', async () => {
    expect((await run({ command: 'check', project: SLUG })).argv).toEqual(['check', '-p', SLUG, '--json']);
    expect((await run({ command: 'check', project: SLUG, args: { formats: '16:9' } })).argv).toEqual(['check', '-p', SLUG, '--formats', '16:9', '--json']);
  });

  it('render: formats, draft and allowDevVoice', async () => {
    expect((await run({ command: 'render', project: SLUG })).argv).toEqual(['render', '-p', SLUG, '--json']);
    expect((await run({ command: 'render', project: SLUG, args: { formats: 'both', draft: true, allowDevVoice: true } })).argv).toEqual(['render', '-p', SLUG, '--formats', 'both', '--draft', '--allow-dev-voice', '--json']);
    expect((await run({ command: 'render', project: SLUG, args: { draft: false } })).argv).toEqual(['render', '-p', SLUG, '--json']);
  });

  it('accepts every documented enum value', async () => {
    for (const style of ['explainer', 'cartoon', 'mixed']) expect((await run({ command: 'make', args: { idea: 'x', style } })).status).toBe(202);
    for (const formats of ['both', '16:9', '9:16']) expect((await run({ command: 'check', project: SLUG, args: { formats } })).status).toBe(202);
    for (const engine of ['say', 'kokoro']) expect((await run({ command: 'make', args: { idea: 'x', engine } })).status).toBe(202);
  });
});

describe('how the process is started', () => {
  it('runs node with the CLI script and the argv, in the repository root, without a shell, with the configured environment', async () => {
    await run({ command: 'status', project: SLUG });
    const call = h.calls[0];
    expect(call?.command).toBe('/usr/bin/node');
    expect(call?.args).toEqual([path.join(h.root, 'packages', 'cli', 'src', 'bin.ts'), 'status', '-p', SLUG, '--json']);
    expect(call?.settings).toEqual({ cwd: h.root, env: { PATH: '/usr/bin', IDEAREEL_TEST: '1' }, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
  });

  it('answers 202 with only the run id', async () => {
    const res = await h.post('/api/runs', { command: 'status', project: SLUG });
    expect(res.status).toBe(202);
    expect(Object.keys(bodyJson(res))).toEqual(['id']);
    expect(String(bodyJson(res).id)).toMatch(/^[a-f0-9]{12}$/);
  });
});

describe('what is refused', () => {
  it.each([
    ['a command that is not in the table', { command: 'doctor' }],
    ['setup', { command: 'setup', args: { yes: true } }],
    ['new', { command: 'new', args: { slug: 'x' } }],
    ['a shell command', { command: 'rm -rf /' }],
    ['a command with an option attached', { command: 'status --json', project: SLUG }],
    ['a command with a trailing newline', { command: 'status\n', project: SLUG }],
    ['a command in capitals', { command: 'MAKE', args: { idea: 'x' } }],
    ['an empty command', { command: '' }],
    ['a numeric command', { command: 5 }],
    ['a null command', { command: null }],
    ['a list as the command', { command: ['status'] }],
    ['no command', {}],
    ['an object-prototype name', { command: '__proto__' }],
    ['another object-prototype name', { command: 'constructor' }],
  ])('%s -> 400 unknown_command', async (_label, body) => {
    expect(await refused(body)).toEqual({ status: 400, code: 'unknown_command' });
  });

  it('refuses a body that has fields the API does not define', async () => {
    expect((await refused({ command: 'status', project: SLUG, cwd: '/' })).code).toBe('unknown_argument');
    expect((await refused({ command: 'status', project: SLUG, argv: ['--evil'] })).code).toBe('unknown_argument');
    expect((await refused({ command: 'status', project: SLUG, env: { A: 'b' } })).code).toBe('unknown_argument');
  });

  it('refuses arguments the command does not take', async () => {
    expect((await refused({ command: 'status', project: SLUG, args: { engine: 'say' } })).code).toBe('unknown_argument');
    expect((await refused({ command: 'validate', project: SLUG, args: { yes: true } })).code).toBe('unknown_argument');
    expect((await refused({ command: 'voice', project: SLUG, args: { formats: 'both' } })).code).toBe('unknown_argument');
    expect((await refused({ command: 'check', project: SLUG, args: { draft: true } })).code).toBe('unknown_argument');
    expect((await refused({ command: 'render', project: SLUG, args: { engine: 'say' } })).code).toBe('unknown_argument');
    expect((await refused({ command: 'plan', args: { idea: 'x', yes: true } })).code).toBe('unknown_argument');
    expect((await refused({ command: 'plan', args: { idea: 'x', render: true } })).code).toBe('unknown_argument');
    expect((await refused({ command: 'plan', args: { idea: 'x', maxCost: 1 } })).code).toBe('unknown_argument');
    expect((await refused({ command: 'make', args: { idea: 'x', stopAfter: 'script' } })).code).toBe('unknown_argument');
    expect((await refused({ command: 'make', args: { idea: 'x', project: SLUG } })).code).toBe('unknown_argument');
  });

  it('refuses a flag passed as a field name', async () => {
    expect((await refused({ command: 'make', args: { idea: 'x', '--yes': true } })).code).toBe('unknown_argument');
    expect((await refused({ command: 'make', args: { idea: 'x', '--max-cost': 99 } })).code).toBe('unknown_argument');
    expect((await refused({ command: 'make', args: { idea: 'x', extra: ['--yes'] } })).code).toBe('unknown_argument');
    expect((await refused({ command: 'make', args: JSON.parse('{"idea":"x","__proto__":{"yes":true}}') as unknown })).code).toBe('unknown_argument');
  });

  it('requires args to be an object', async () => {
    for (const args of ['x', 5, [], ['idea'], null, true]) expect((await refused({ command: 'make', args })).code, JSON.stringify(args)).toBe('invalid_argument');
  });

  describe('the project', () => {
    it.each(['validate', 'compile', 'qa', 'status', 'voice', 'check', 'render'])('%s needs one', async (command) => {
      expect((await refused({ command })).code).toBe('invalid_project');
    });

    it('must be a well-formed name that exists', async () => {
      for (const project of [5, null, [SLUG], { slug: SLUG }, '', 'UPPER', '-x', '../x', `${SLUG} --yes`, `${SLUG}\n`, `${SLUG}/..`, '/etc', 'a b']) {
        expect(await refused({ command: 'status', project }), JSON.stringify(project)).toEqual({ status: 400, code: 'invalid_project' });
      }
      expect(await refused({ command: 'status', project: '20261130-does-not-exist' })).toEqual({ status: 404, code: 'project_not_found' });
    });

    it('is not accepted for make and plan, which create their own', async () => {
      expect((await refused({ command: 'make', project: SLUG, args: { idea: 'x' } })).code).toBe('unknown_argument');
      expect((await refused({ command: 'plan', project: SLUG, args: { idea: 'x' } })).code).toBe('unknown_argument');
    });
  });

  describe('the idea', () => {
    it('is required, and must be text', async () => {
      for (const args of [{}, { idea: 5 }, { idea: null }, { idea: ['x'] }, { idea: '' }, { idea: '   ' }, { idea: '\n\t ' }]) {
        expect((await refused({ command: 'make', args })).code, JSON.stringify(args)).toBe('invalid_argument');
      }
    });

    it('is 1 to 600 characters after trimming', async () => {
      expect((await run({ command: 'make', args: { idea: 'x'.repeat(600) } })).status).toBe(202);
      expect((await run({ command: 'make', args: { idea: `  ${'x'.repeat(600)}  ` } })).status).toBe(202);
      expect((await run({ command: 'make', args: { idea: 'x' } })).status).toBe(202);
      expect(await refused({ command: 'make', args: { idea: 'x'.repeat(601) } })).toEqual({ status: 400, code: 'invalid_argument' });
    });

    it('is sent trimmed, as one argument', async () => {
      expect((await run({ command: 'make', args: { idea: '  how it works  ' } })).argv).toEqual(['make', 'how it works', '--json']);
    });

    it.each(['--yes', '-p other', '-', '--', ' --render', '\n--max-cost 99', '-5 degrees is cold', '--idea=x'])('may not start with a hyphen: %j', async (idea) => {
      expect(await refused({ command: 'make', args: { idea } })).toEqual({ status: 400, code: 'invalid_argument' });
      expect((await refused({ command: 'plan', args: { idea } })).code).toBe('invalid_argument');
    });

    it('may contain a hyphen anywhere else, and any language', async () => {
      for (const idea of ['how e-mail works -- briefly', 'x -y', '为什么天空是蓝色的？', 'Wie funktioniert ein Gesetz? Éa ñ', 'emoji 🎬 allowed']) {
        expect((await run({ command: 'make', args: { idea } })).argv, idea).toEqual(['make', idea, '--json']);
      }
    });

    it('may span lines and contain tabs, but no other control character', async () => {
      expect((await run({ command: 'make', args: { idea: 'first line\nsecond line\twith a tab\r\nthird' } })).status).toBe(202);
      for (const idea of ['a\u0000b', 'bell\u0007', 'esc\u001b[31m', 'del\u007f', 'c1\u0085x']) {
        expect(await refused({ command: 'make', args: { idea } }), JSON.stringify(idea)).toEqual({ status: 400, code: 'invalid_argument' });
      }
    });
  });

  describe('options', () => {
    it.each([
      ['seconds below the minimum', { seconds: 59 }],
      ['seconds above the maximum', { seconds: 181 }],
      ['fractional seconds', { seconds: 90.5 }],
      ['seconds as text', { seconds: '90' }],
      ['null seconds', { seconds: null }],
      ['negative seconds', { seconds: -90 }],
      ['unknown style', { style: 'anime' }],
      ['style in capitals', { style: 'Explainer' }],
      ['formats landscape (only both, 16:9 and 9:16)', { formats: 'landscape' }],
      ['formats with an extra option', { formats: 'both --yes' }],
      ['unknown engine', { engine: 'elevenlabs' }],
      ['the fake engine on make', { engine: 'fake' }],
      ['an engine with an option attached', { engine: 'say --yes' }],
      ['maxCost below 0.1', { maxCost: 0.09 }],
      ['maxCost above 20', { maxCost: 20.01 }],
      ['maxCost zero', { maxCost: 0 }],
      ['maxCost as text', { maxCost: '1' }],
      ['maxCost null', { maxCost: null }],
      ['yes as text', { yes: 'true' }],
      ['yes as a number', { yes: 1 }],
      ['render as text', { render: 'yes' }],
      ['an empty slug', { slug: '' }],
      ['a slug in capitals', { slug: 'ABC' }],
      ['a slug with an underscore', { slug: 'a_b' }],
      ['a slug that starts with a hyphen', { slug: '-x' }],
      ['a slug that looks like a path', { slug: '../x' }],
      ['a slug with an option attached', { slug: 'a --yes' }],
      ['a slug of 41 characters', { slug: 'x'.repeat(41) }],
    ])('make refuses %s', async (_label, args) => {
      expect(await refused({ command: 'make', args: { idea: 'x', ...args } })).toEqual({ status: 400, code: 'invalid_argument' });
    });

    it('accepts the limits themselves', async () => {
      for (const args of [{ seconds: 60 }, { seconds: 180 }, { maxCost: 0.1 }, { maxCost: 20 }, { slug: 'x' }, { slug: 'x'.repeat(40) }, { slug: '0abc-9' }]) {
        expect((await run({ command: 'make', args: { idea: 'x', ...args } })).status, JSON.stringify(args)).toBe(202);
      }
    });

    it('plan refuses a stopAfter that is not script or stage', async () => {
      for (const stopAfter of ['review', 'Script', 'script --yes', 1, true]) {
        expect((await refused({ command: 'plan', args: { idea: 'x', stopAfter } })).code).toBe('invalid_argument');
      }
    });

    it('voice, check and render refuse bad values too', async () => {
      expect((await refused({ command: 'voice', project: SLUG, args: { engine: 'kokoro; rm -rf /' } })).code).toBe('invalid_argument');
      expect((await refused({ command: 'check', project: SLUG, args: { formats: 'portrait' } })).code).toBe('invalid_argument');
      expect((await refused({ command: 'render', project: SLUG, args: { draft: 'yes' } })).code).toBe('invalid_argument');
      expect((await refused({ command: 'render', project: SLUG, args: { allowDevVoice: 1 } })).code).toBe('invalid_argument');
    });
  });
});

describe('request data is never interpreted by a shell or as an option', () => {
  const nasty = [
    '$(touch /tmp/pwned)',
    '`touch /tmp/pwned`',
    'x; rm -rf /',
    'x && echo hi',
    'x | cat /etc/passwd',
    'x > /tmp/pwned',
    "x' --yes '",
    'x" --max-cost "999',
    'x --yes',
    'x --max-cost 999 --render',
    'x\n--yes',
    '${HOME}',
    '~/secrets',
    '*',
    'a\\b',
  ];

  it.each(nasty)('passes %j as exactly one argument, with no shell', async (idea) => {
    const { status, argv } = await run({ command: 'make', args: { idea } });
    expect(status).toBe(202);
    expect(argv).toEqual(['make', idea.trim(), '--json']);
    expect(h.calls.at(-1)?.settings.shell).toBe(false);
  });

  it('keeps the argument count fixed whatever the idea contains', async () => {
    await run({ command: 'make', args: { idea: nasty.join(' ') } });
    expect(h.calls.at(-1)?.args).toHaveLength(4);
  });

  it('is sent to the process by the router, never through anything but the argument list', async () => {
    const res = await h.app.handle(request('POST', '/api/runs', { json: { command: 'make', args: { idea: 'x' }, shell: true } }));
    expect(res.status).toBe(400);
    expect(h.calls).toHaveLength(0);
  });
});
