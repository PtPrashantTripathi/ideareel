import { createInterface } from 'node:readline/promises';

// The approval protocol. Only `setup` commands download or install anything, and every one of them goes through here:
// it prints WHAT will happen, WHY, how BIG it is, WHERE it goes and the exact COMMANDS, then asks y/N on a terminal.
// Without a terminal it exits with code 8 unless --yes was passed explicitly; --yes is never implied by another flag.

export interface ApprovalRequest {
  what: string;
  why: string;
  /** human-readable size; say "unverified" when it was not measured */
  size: string;
  destination: string;
  commands: string[];
}

export class ApprovalRequiredError extends Error {
  readonly exitCode = 8;
  constructor(message: string) {
    super(message);
    this.name = 'ApprovalRequiredError';
  }
}

export function describeApproval(req: ApprovalRequest): string {
  return [
    `About to: ${req.what}`,
    `Why:      ${req.why}`,
    `Size:     ${req.size}`,
    `Where:    ${req.destination}`,
    'Commands:',
    ...req.commands.map((c) => `  ${c}`),
  ].join('\n');
}

export interface Prompter {
  isTTY: boolean;
  ask(question: string): Promise<string>;
}

export function terminalPrompter(): Prompter {
  const isTTY = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  return {
    isTTY,
    ask: async (question) => {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return await rl.question(question);
      } finally {
        rl.close();
      }
    },
  };
}

/** Resolves when the user (or an explicit --yes) approves. Throws ApprovalRequiredError (exit code 8) otherwise. */
export async function requestApproval(req: ApprovalRequest, opts: { yes: boolean; prompter?: Prompter; print: (line: string) => void }): Promise<void> {
  opts.print(describeApproval(req));
  if (opts.yes) {
    opts.print('Approved with --yes.');
    return;
  }
  const prompter = opts.prompter ?? terminalPrompter();
  if (!prompter.isTTY) throw new ApprovalRequiredError('approval required but there is no terminal to ask on: re-run with --yes to approve explicitly');
  const answer = (await prompter.ask('Proceed? [y/N] ')).trim().toLowerCase();
  if (answer !== 'y' && answer !== 'yes') throw new ApprovalRequiredError('not approved; nothing was changed');
}
