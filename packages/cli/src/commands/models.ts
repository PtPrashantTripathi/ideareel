import type { Context } from '../context.ts';
import { hasAnthropicKey } from '../env.ts';
import { CliError, EXIT } from '../errors.ts';

// `ideareel models`: ask the API (or the gateway named by ANTHROPIC_BASE_URL) which models the key may use. Free; prints model ids only, never the key or the address.

interface ModelRow {
  id?: unknown;
}

export async function runModels(ctx: Context): Promise<string[]> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!hasAnthropicKey() || key === undefined) throw new CliError('ANTHROPIC_API_KEY is not set (put it in .env or export it in your shell)', EXIT.environment);
  const base = (process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com').replace(/\/+$/, '');
  const url = base.endsWith('/v1') ? `${base}/models` : `${base}/v1/models`;
  let response: Response;
  try {
    // both header styles: Anthropic's own API wants x-api-key, most gateways accept a bearer token
    response = await fetch(url, { headers: { 'x-api-key': key, authorization: `Bearer ${key}`, 'anthropic-version': '2023-06-01' } });
  } catch (e) {
    throw new CliError(`could not reach the API address (${e instanceof Error ? e.message : String(e)})`, EXIT.environment);
  }
  if (!response.ok) throw new CliError(`the model list was refused: HTTP ${response.status} ${(await response.text()).slice(0, 300).replaceAll(key, '***')}`, EXIT.environment);
  const body = (await response.json()) as { data?: ModelRow[] };
  const ids = (body.data ?? []).map((m) => m.id).filter((id): id is string => typeof id === 'string').sort();
  ctx.say(ids.length === 0 ? 'the key lists no models' : `models this key can use (${ids.length}):\n${ids.map((id) => `  ${id}`).join('\n')}`);
  ctx.say(`configured model: ${ctx.config.llm.model}${ids.includes(ctx.config.llm.model) ? ' (allowed)' : ' (NOT in the list)'}`);
  ctx.event({ event: 'models', models: ids });
  return ids;
}
