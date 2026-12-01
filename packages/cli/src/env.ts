import path from 'node:path';

// `.env` loading. The owner creates `.env` (copy of env.example) with ANTHROPIC_API_KEY; the CLI loads it at start-up so every command, `doctor`
// and the web page's child processes see the key. Values already in the shell win over the file (process.loadEnvFile never overrides).
// The key is never printed or logged anywhere: callers only ever ask whether it is present.

export type DotEnvResult = 'loaded' | 'missing' | 'unreadable';

export function loadDotEnv(repoRoot: string, load: (file: string) => void = (file) => process.loadEnvFile(file)): DotEnvResult {
  try {
    load(path.join(repoRoot, '.env'));
    return 'loaded';
  } catch (e) {
    // ENOENT is the normal "no .env yet" case; anything else (a permission error inside a sandbox) means "could not read it"
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable';
  }
}

/** True when the API key is available to this process. Never returns or logs the value. */
export const hasAnthropicKey = (env: NodeJS.ProcessEnv = process.env): boolean => typeof env.ANTHROPIC_API_KEY === 'string' && env.ANTHROPIC_API_KEY.trim() !== '';
