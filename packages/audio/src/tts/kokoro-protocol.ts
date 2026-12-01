// The wire format between the Kokoro client and python/voice-worker/tts_worker.py: JSON objects, one per line. Parsing is strict
// about what the mapping code relies on and tolerant of everything else, so a worker that grows a field never breaks an old client.

export const KOKORO_PROTOCOL = 1;

export interface WorkerRequest {
  id: string;
  /** What Kokoro speaks (prepareSpeech().spoken). */
  text: string;
  voice: string;
  speed: number;
  lang: 'a' | 'b';
  seed: number;
  /** Absolute path the worker writes the 24 kHz float WAV to (atomically). */
  out: string;
}

export interface WorkerToken {
  /** Token text as misaki produced it: a word (contractions and hyphenated words merged), a number, or one punctuation mark. */
  text: string;
  /** The whitespace that follows the token in the spoken text ('' or ' '). */
  ws: string;
  /** Seconds from the start of the whole line's audio; null when Kokoro could not time the token (it stays None past the phoneme budget). */
  start_ts: number | null;
  end_ts: number | null;
  phonemes: string | null;
}

export interface WorkerChunk {
  /** First sample of the chunk in the concatenated 24 kHz audio. */
  start: number;
  samples: number;
  /** Phoneme characters Kokoro fed the model, and durations it returned. A healthy chunk has n_dur === n_ps + 2 (bos and eos). */
  n_ps: number;
  n_dur: number;
}

export interface WorkerSuccess {
  id: string;
  ok: true;
  sr: number;
  samples: number;
  phonemes: string;
  pred_dur: number[];
  tokens: WorkerToken[];
  graphemes: string;
  chunks: WorkerChunk[];
  rtf: number;
}

export interface WorkerFailure {
  id: string | null;
  ok: false;
  error: string;
}

export interface ReadyEvent {
  protocol: number;
  device: string;
  versions: Record<string, string>;
}

export type WorkerMessage =
  | { kind: 'ready'; ready: ReadyEvent }
  | { kind: 'fatal'; error: string }
  | { kind: 'success'; response: WorkerSuccess }
  | { kind: 'failure'; response: WorkerFailure }
  /** Valid JSON that is not a well-formed message. `id` is set when a request can be failed with it. */
  | { kind: 'malformed'; id: string | null; reason: string };

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function timeOrNull(value: unknown): number | null {
  return isNumber(value) ? value : null;
}

function parseToken(value: unknown): WorkerToken | undefined {
  if (!isRecord(value) || typeof value['text'] !== 'string') return undefined;
  return {
    text: value['text'],
    ws: typeof value['ws'] === 'string' ? value['ws'] : '',
    start_ts: timeOrNull(value['start_ts']),
    end_ts: timeOrNull(value['end_ts']),
    phonemes: typeof value['phonemes'] === 'string' ? value['phonemes'] : null,
  };
}

function parseChunk(value: unknown): WorkerChunk | undefined {
  if (!isRecord(value)) return undefined;
  const { start, samples, n_ps, n_dur } = value;
  if (!isNumber(start) || !isNumber(samples) || !isNumber(n_ps) || !isNumber(n_dur)) return undefined;
  return { start, samples, n_ps, n_dur };
}

function parseSuccess(id: string, value: Json): WorkerMessage {
  const { sr, samples, phonemes, pred_dur, tokens, graphemes, chunks, rtf } = value;
  if (!isNumber(sr) || sr <= 0 || !isNumber(samples) || samples <= 0) return { kind: 'malformed', id, reason: 'response lacks sr/samples' };
  if (!Array.isArray(tokens) || !Array.isArray(chunks) || !Array.isArray(pred_dur) || typeof phonemes !== 'string') {
    return { kind: 'malformed', id, reason: 'response lacks tokens/chunks/pred_dur/phonemes' };
  }
  const parsedTokens = tokens.map(parseToken);
  const parsedChunks = chunks.map(parseChunk);
  if (parsedTokens.includes(undefined) || parsedChunks.includes(undefined) || !pred_dur.every(isNumber)) {
    return { kind: 'malformed', id, reason: 'response has a malformed token, chunk or duration' };
  }
  return {
    kind: 'success',
    response: {
      id,
      ok: true,
      sr,
      samples,
      phonemes,
      pred_dur: pred_dur as number[],
      tokens: parsedTokens as WorkerToken[],
      graphemes: typeof graphemes === 'string' ? graphemes : '',
      chunks: parsedChunks as WorkerChunk[],
      rtf: isNumber(rtf) ? rtf : 0,
    },
  };
}

/** Parse one stdout line. Returns undefined for anything that is not JSON (a stray library print the worker's fd guard missed). */
export function parseWorkerLine(line: string): WorkerMessage | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;

  if (value['event'] === 'ready') {
    const versions: Record<string, string> = {};
    if (isRecord(value['versions'])) for (const [name, v] of Object.entries(value['versions'])) versions[name] = String(v);
    if (!isNumber(value['protocol']) || typeof value['device'] !== 'string') {
      return { kind: 'malformed', id: null, reason: 'ready event lacks protocol/device' };
    }
    return { kind: 'ready', ready: { protocol: value['protocol'], device: value['device'], versions } };
  }
  if (value['event'] === 'fatal') return { kind: 'fatal', error: String(value['error'] ?? 'unknown error') };

  const id = typeof value['id'] === 'string' ? value['id'] : null;
  if (value['ok'] === false) return { kind: 'failure', response: { id, ok: false, error: String(value['error'] ?? 'unknown error') } };
  if (value['ok'] === true && id !== null) return parseSuccess(id, value);
  return { kind: 'malformed', id, reason: 'neither an event nor a response' };
}
