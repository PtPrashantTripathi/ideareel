// Exit codes (docs/design/04-integration.md). Commands set process.exitCode for expected outcomes (a failed gate is not a crash);
// anything thrown with an `exitCode` property (CliError, ApprovalRequiredError) keeps its code, everything else is 1.
export const EXIT = {
  ok: 0,
  unexpected: 1,
  /** the storyboard needs attention (validation errors) */
  storyboard: 2,
  refusal: 3,
  /** the duration could not be fitted to the ask (or is outside 60-180 s) */
  fit: 4,
  cost: 5,
  /** environment or a prerequisite stage is missing (no browser, no facts.json, Kokoro not set up) */
  environment: 6,
  /** a QA or layout gate failed */
  gate: 7,
  approval: 8,
  interrupted: 130,
} as const;

export class CliError extends Error {
  readonly exitCode: number;
  constructor(message: string, exitCode: number) {
    super(message);
    this.name = 'CliError';
    this.exitCode = exitCode;
  }
}

export function exitCodeOf(error: unknown): number {
  if (typeof error === 'object' && error !== null && 'exitCode' in error) {
    const code = (error as { exitCode: unknown }).exitCode;
    if (typeof code === 'number' && Number.isInteger(code) && code > 0) return code;
  }
  return EXIT.unexpected;
}
