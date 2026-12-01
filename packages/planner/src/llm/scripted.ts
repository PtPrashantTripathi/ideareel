import type { LlmClient, LlmRequest, LlmResponse, LlmStage, LlmStopReason, LlmUsage } from './client.ts';
import { estimateCostUsd } from './pricing.ts';
import { emptyUsage } from './usage.ts';

// Scripted client: the test double for the planner (docs/design/01 "Testability seam"). Handlers answer by stage, label or any
// predicate; every request is recorded together with a logical clock, so tests can assert what was asked, in which order and with
// how much overlap (scene 1 alone first, then a pool) without sleeping or touching a real timer.

export interface ScriptedReply {
  /** The JSON text the model "returns"... */
  text?: string;
  /** ...or an object that is serialized for you. */
  json?: unknown;
  /** Default 'end_turn'. Anything else returns empty text, like a real client. */
  stopReason?: LlmStopReason;
  refusalCategory?: string;
  usage?: Partial<LlmUsage>;
  /** Default: estimateCostUsd(usage, request.model). */
  usd?: number;
  latencyMs?: number;
  requestId?: string | null;
  fellBack?: boolean;
}

export interface ScriptedContext {
  /** 1-based sequence number of this call across the whole client. */
  call: number;
  /** 1-based index of this call among the calls this handler answered. */
  nth: number;
}

/** A reply, its JSON text, or a function producing either (it may be async to hold a call open, or throw to simulate an API error). */
export type ScriptedResponse = string | ScriptedReply | ((req: LlmRequest, ctx: ScriptedContext) => string | ScriptedReply | Promise<string | ScriptedReply>);

export interface ScriptedHandler {
  stage?: LlmStage | readonly LlmStage[];
  label?: string | RegExp;
  when?: (req: LlmRequest) => boolean;
  /** One response for every matching call, or a queue: each matching call takes the next entry and an exhausted queue stops matching. */
  respond: ScriptedResponse | readonly ScriptedResponse[];
}

export interface ScriptedCall {
  /** 1-based, in the order calls started. */
  seq: number;
  request: LlmRequest;
  /** Position of the start event on a clock shared by all start and finish events of the client. */
  startTick: number;
  /** Position of the finish event; null while the call is still open. */
  endTick: number | null;
  response: LlmResponse | null;
  error: unknown;
}

export interface ScriptedClient extends LlmClient {
  readonly calls: readonly ScriptedCall[];
  /** The highest number of calls that were open at the same time. */
  readonly maxInFlight: number;
}

function matches(handler: ScriptedHandler, req: LlmRequest): boolean {
  if (handler.stage !== undefined) {
    const stages = typeof handler.stage === 'string' ? [handler.stage] : handler.stage;
    if (!stages.includes(req.stage)) return false;
  }
  if (typeof handler.label === 'string' && handler.label !== req.label) return false;
  if (handler.label instanceof RegExp && !handler.label.test(req.label)) return false;
  return handler.when === undefined || handler.when(req);
}

function toResponse(reply: string | ScriptedReply, req: LlmRequest, seq: number): LlmResponse {
  const r = typeof reply === 'string' ? { text: reply } : reply;
  const stopReason = r.stopReason ?? 'end_turn';
  const usage: LlmUsage = { ...emptyUsage(), ...r.usage };
  const out: LlmResponse = {
    text: stopReason === 'end_turn' ? (r.text ?? (r.json === undefined ? '' : JSON.stringify(r.json))) : '',
    stopReason,
    usage,
    usd: r.usd ?? estimateCostUsd(usage, req.model),
    latencyMs: r.latencyMs ?? 0,
    requestId: r.requestId === undefined ? `req_scripted_${seq}` : r.requestId,
    cached: false,
    fellBack: r.fellBack ?? false,
  };
  if (stopReason === 'refusal') out.refusalCategory = r.refusalCategory ?? 'unspecified';
  return out;
}

export function createScriptedClient(handlers: readonly ScriptedHandler[]): ScriptedClient {
  const calls: ScriptedCall[] = [];
  const answered = new Map<ScriptedHandler, number>();
  let tick = 0;
  let inFlight = 0;
  let maxInFlight = 0;

  function pick(req: LlmRequest): { handler: ScriptedHandler; response: ScriptedResponse; nth: number } | null {
    for (const handler of handlers) {
      if (!matches(handler, req)) continue;
      const nth = (answered.get(handler) ?? 0) + 1;
      if (Array.isArray(handler.respond)) {
        const queue = handler.respond as readonly ScriptedResponse[];
        if (nth > queue.length) continue; // exhausted: let a later handler answer
        answered.set(handler, nth);
        return { handler, response: queue[nth - 1] as ScriptedResponse, nth };
      }
      answered.set(handler, nth);
      return { handler, response: handler.respond as ScriptedResponse, nth };
    }
    return null;
  }

  return {
    id: 'scripted',
    get calls() {
      return calls;
    },
    get maxInFlight() {
      return maxInFlight;
    },
    async call(req, signal): Promise<LlmResponse> {
      signal?.throwIfAborted();
      const seq = calls.length + 1;
      const record: ScriptedCall = { seq, request: req, startTick: ++tick, endTick: null, response: null, error: null };
      calls.push(record);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        const chosen = pick(req);
        if (!chosen) {
          const known = calls.filter((c) => c !== record).length;
          throw new Error(`scripted client: no handler answers stage "${req.stage}" label "${req.label}" (call #${seq}; ${known} earlier calls, ${handlers.length} handlers)`);
        }
        const reply = typeof chosen.response === 'function' ? await chosen.response(req, { call: seq, nth: chosen.nth }) : chosen.response;
        signal?.throwIfAborted();
        record.response = toResponse(reply, req, seq);
        return record.response;
      } catch (error) {
        record.error = error;
        throw error;
      } finally {
        inFlight -= 1;
        record.endTick = ++tick;
      }
    },
  };
}
