import { describe, expect, it } from 'vitest';
import { ApprovalRequiredError, describeApproval, requestApproval, type ApprovalRequest, type Prompter } from '../src/approval.ts';

const req: ApprovalRequest = {
  what: 'download a thing',
  why: 'it is needed',
  size: 'about 10 MB',
  destination: '/tmp/thing',
  commands: ['download-thing --to /tmp/thing'],
};
const prompter = (isTTY: boolean, answer = ''): Prompter => ({ isTTY, ask: async () => answer });

describe('approval protocol', () => {
  it('states what, why, size, destination and the exact commands', () => {
    const text = describeApproval(req);
    for (const needle of ['download a thing', 'it is needed', 'about 10 MB', '/tmp/thing', 'download-thing --to /tmp/thing']) expect(text).toContain(needle);
  });

  it('proceeds only on an explicit yes from a terminal', async () => {
    const lines: string[] = [];
    await expect(requestApproval(req, { yes: false, prompter: prompter(true, 'y'), print: (l) => lines.push(l) })).resolves.toBeUndefined();
    await expect(requestApproval(req, { yes: false, prompter: prompter(true, 'YES'), print: () => undefined })).resolves.toBeUndefined();
    expect(lines.join('\n')).toContain('download a thing'); // it always shows what it is about to do first
  });

  it('refuses on no, on an empty answer and on anything else', async () => {
    for (const answer of ['n', '', 'maybe', 'yep']) {
      await expect(requestApproval(req, { yes: false, prompter: prompter(true, answer), print: () => undefined })).rejects.toBeInstanceOf(ApprovalRequiredError);
    }
  });

  it('exits with code 8 when there is no terminal and no explicit --yes', async () => {
    try {
      await requestApproval(req, { yes: false, prompter: prompter(false), print: () => undefined });
      expect.unreachable('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(ApprovalRequiredError);
      expect((e as ApprovalRequiredError).exitCode).toBe(8);
      expect((e as Error).message).toContain('--yes');
    }
  });

  it('honours an explicit --yes even without a terminal, and never asks', async () => {
    let asked = false;
    const p: Prompter = { isTTY: false, ask: async () => ((asked = true), '') };
    await expect(requestApproval(req, { yes: true, prompter: p, print: () => undefined })).resolves.toBeUndefined();
    expect(asked).toBe(false);
  });
});
