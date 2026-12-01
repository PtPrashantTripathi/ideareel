// Rebuilds the recorded-style worker responses in this folder: `node fixtures/audio/kokoro/make-fixtures.ts`.
// The responses are HAND-BUILT from the documented structure of Kokoro 0.9.4 (no Kokoro was run): tokens as misaki cuts them,
// per-character durations in 25 ms frames with bos/eos, and start_ts/end_ts computed by a transcription of KPipeline.join_timestamps
// (divisor 80, first token at (pred_dur[0] - 3) frames, tokens tile contiguously, a token past the duration budget stays null).
// Replace them with real recordings once `ideareel setup voice` has run; the golden test accepts any file of this shape.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mapKokoroWords } from '../../../packages/audio/src/align/kokoro-words.ts';

type Tok = [text: string, phonemes: string | null, ws: ' ' | ''];

interface Case {
  name: string;
  description: string;
  text: string;
  spoken: string;
  /** One list of tokens per Kokoro chunk. */
  chunks: Tok[][];
  /** Tokens from this index on keep start_ts/end_ts = null (Kokoro ran out of duration budget). */
  untimedFrom?: number;
  /** Corrupt the duration array: drop this many entries from the first chunk (a phoneme character missing from the vocabulary). */
  dropDurations?: number;
}

const SR = 24000;
const pseudoDuration = (ch: string): number => (ch === ' ' ? 4 : '.,—'.includes(ch) ? 8 : 2 + ((ch.codePointAt(0) ?? 0) % 5)); // frames of 25 ms

function buildChunk(tokens: Tok[], startSample: number, untimedFrom: number | undefined, tokenOffset: number) {
  const ps = tokens
    .map(([, p, ws]) => (p ?? '') + (ws === ' ' ? ' ' : ''))
    .join('')
    .trim();
  const chars = [...ps];
  const dur = [5, ...chars.map(pseudoDuration), 3]; // bos 5 frames, eos 3 frames
  // KPipeline.join_timestamps
  const out: { start: number | null; end: number | null }[] = tokens.map(() => ({ start: null, end: null }));
  let left = 2 * Math.max(0, dur[0] - 3);
  let right = left;
  let i = 1;
  for (let t = 0; t < tokens.length; t++) {
    const [, p, ws] = tokens[t] as Tok;
    if (i >= dur.length - 1) break;
    if (!p) {
      if (ws) {
        i += 1;
        left = right + dur[i];
        right = left + dur[i];
        i += 1;
      }
      continue;
    }
    const j = i + [...p].length;
    if (j >= dur.length) break;
    const start = left / 80;
    const tokenDur = dur.slice(i, j).reduce((a, b) => a + b, 0);
    const spaceDur = ws ? dur[j] : 0;
    left = right + 2 * tokenDur + spaceDur;
    out[t] = { start, end: left / 80 };
    right = left + spaceDur;
    i = j + (ws ? 1 : 0);
  }
  const samples = dur.reduce((a, b) => a + b, 0) * 600;
  const shift = startSample / SR;
  return {
    ps,
    dur,
    samples,
    tokens: tokens.map(([text, phonemes, ws], t) => {
      const { start, end } = out[t] as { start: number | null; end: number | null };
      const dropped = untimedFrom !== undefined && tokenOffset + t >= untimedFrom;
      return {
        text,
        ws,
        start_ts: start === null || dropped ? null : Math.round((start + shift) * 1e6) / 1e6,
        end_ts: end === null || dropped ? null : Math.round((end + shift) * 1e6) / 1e6,
        phonemes,
      };
    }),
  };
}

function record(c: Case) {
  let offset = 0;
  let tokenOffset = 0;
  const built = c.chunks.map((tokens) => {
    const chunk = buildChunk(tokens, offset, c.untimedFrom, tokenOffset);
    const entry = { chunk, start: offset };
    offset += chunk.samples;
    tokenOffset += tokens.length;
    return entry;
  });
  const first = built[0];
  const pred = built.flatMap(({ chunk }) => chunk.dur);
  if (first && c.dropDurations) pred.splice(first.chunk.dur.length - c.dropDurations, c.dropDurations); // drop from the end of chunk 1
  const response = {
    id: 'r1',
    ok: true,
    sr: SR,
    samples: offset,
    phonemes: built.map(({ chunk }) => chunk.ps).join(''),
    pred_dur: pred,
    tokens: built.flatMap(({ chunk }) => chunk.tokens),
    graphemes: c.spoken,
    chunks: built.map(({ chunk, start }, n) => ({
      start,
      samples: chunk.samples,
      n_ps: [...chunk.ps].length,
      n_dur: n === 0 && c.dropDurations ? chunk.dur.length - c.dropDurations : chunk.dur.length,
    })),
    rtf: 0.21,
  };
  // The golden answer is what the mapper says today, REVIEWED by eye when the fixture was made; the golden test pins it.
  const pcm = new Float32Array(offset * 2).fill(0.3); // 48 kHz, loud everywhere: the whole file counts as speech
  const mapped = mapKokoroWords({ text: c.text, spoken: c.spoken, response: response as never, pcm });
  return { description: c.description, text: c.text, spoken: c.spoken, response, expected: { timing: mapped.timing, words: mapped.words, notes: mapped.notes } };
}

const cases: Case[] = [
  {
    name: 'simple',
    description: 'Plain words with a sentence-final period token.',
    text: 'The bill goes to the House.',
    spoken: 'The bill goes to the House.',
    chunks: [[['The', 'ðə', ' '], ['bill', 'bˈɪl', ' '], ['goes', 'ɡˈOz', ' '], ['to', 'tə', ' '], ['the', 'ðə', ' '], ['House', 'hˈWs', ''], ['.', '.', '']]],
  },
  {
    name: 'contractions',
    description: "misaki merges contractions into one token (\"don't\", \"it's\"); the comma is its own token.",
    text: "I don't think so, it's fine.",
    spoken: "I don't think so, it's fine.",
    chunks: [[['I', 'ˌI', ' '], ["don't", 'dˈOnt', ' '], ['think', 'θˈɪŋk', ' '], ['so', 'sˈO', ''], [',', ',', ' '], ["it's", 'ɪts', ' '], ['fine', 'fˈIn', ''], ['.', '.', '']]],
  },
  {
    name: 'hyphen',
    description: 'A hyphenated word is ONE token.',
    text: 'A state-of-the-art engine.',
    spoken: 'A state-of-the-art engine.',
    chunks: [[['A', 'ɐ', ' '], ['state-of-the-art', 'stˈATəvðɪˈɑɹt', ' '], ['engine', 'ˈɛnʤən', ''], ['.', '.', '']]],
  },
  {
    name: 'digits',
    description: 'Digits stay one token each (misaki expands them itself); the currency sign has no phonemes, hence no times.',
    text: 'Revenue hit 2026 units and $4.5 million.',
    spoken: 'Revenue hit 2026 units and $4.5 million.',
    chunks: [
      [
        ['Revenue', 'ɹˈɛvənˌu', ' '],
        ['hit', 'hˈɪt', ' '],
        ['2026', 'twˈɛnti twˈɛnti sˈɪks', ' '],
        ['units', 'jˈunəts', ' '],
        ['and', 'ænd', ' '],
        ['$', null, ''],
        ['4.5', 'fˈɔɹ pɔɪnt fˈIv', ' '],
        ['million', 'mˈɪljən', ''],
        ['.', '.', ''],
      ],
    ],
  },
  {
    name: 'acronym',
    description: 'prepareSpeech spells "SQL" and "API" out letter by letter: 6 display words, 10 spoken words, 10 tokens.',
    text: 'Use the SQL API now.',
    spoken: 'Use the S Q L A P I now.',
    chunks: [
      [
        ['Use', 'jˈuz', ' '],
        ['the', 'ðə', ' '],
        ['S', 'ˈɛs', ' '],
        ['Q', 'kjˈu', ' '],
        ['L', 'ˈɛl', ' '],
        ['A', 'ˈA', ' '],
        ['P', 'pˈi', ' '],
        ['I', 'ˈI', ' '],
        ['now', 'nˈW', ''],
        ['.', '.', ''],
      ],
    ],
  },
  {
    name: 'symbols',
    description: '"50%" is spoken "50 percent" (two spoken words for one display word); the lone dash is a symbol-only word with no timing of its own.',
    text: 'Rates rose 50% — fast',
    spoken: 'Rates rose 50 percent — fast',
    chunks: [[['Rates', 'ɹˈATs', ' '], ['rose', 'ɹˈOz', ' '], ['50', 'fˈɪfti', ' '], ['percent', 'pəɹsˈɛnt', ' '], ['—', '—', ' '], ['fast', 'fˈæst', '']]],
  },
  {
    name: 'trailing-symbol',
    description: 'A symbol-only word at the end of the line is interpolated in the trailing gap.',
    text: 'Wait for it —',
    spoken: 'Wait for it —',
    chunks: [[['Wait', 'wˈAt', ' '], ['for', 'fɔɹ', ' '], ['it', 'ɪt', ' '], ['—', '—', '']]],
  },
  {
    name: 'short',
    description: 'A two-word line (Kokoro is weakest under three words, but the timing facts are normal).',
    text: 'Hello there.',
    spoken: 'Hello there.',
    chunks: [[['Hello', 'həlˈO', ' '], ['there', 'ðˈɛɹ', ''], ['.', '.', '']]],
  },
  {
    name: 'bad-durations',
    description: 'pred_dur has one entry too few for the phoneme string (a phoneme character was silently filtered): proportional fallback.',
    text: 'The bill goes to the House.',
    spoken: 'The bill goes to the House.',
    chunks: [[['The', 'ðə', ' '], ['bill', 'bˈɪl', ' '], ['goes', 'ɡˈOz', ' '], ['to', 'tə', ' '], ['the', 'ðə', ' '], ['House', 'hˈWs', ''], ['.', '.', '']]],
    dropDurations: 1,
  },
  {
    name: 'multi-chunk',
    description: 'Two Kokoro chunks: token times of the second chunk continue after the first chunk\'s audio.',
    text: 'The bill goes to the House. Then the Senate votes.',
    spoken: 'The bill goes to the House. Then the Senate votes.',
    chunks: [
      [['The', 'ðə', ' '], ['bill', 'bˈɪl', ' '], ['goes', 'ɡˈOz', ' '], ['to', 'tə', ' '], ['the', 'ðə', ' '], ['House', 'hˈWs', ''], ['.', '.', '']],
      [['Then', 'ðˈɛn', ' '], ['the', 'ðə', ' '], ['Senate', 'sˈɛnət', ' '], ['votes', 'vˈOts', ''], ['.', '.', '']],
    ],
  },
  {
    name: 'untimed-tail',
    description: 'Kokoro left the last three tokens without times (duration budget exhausted): too few native words, proportional fallback.',
    text: 'The bill goes to the House.',
    spoken: 'The bill goes to the House.',
    chunks: [[['The', 'ðə', ' '], ['bill', 'bˈɪl', ' '], ['goes', 'ɡˈOz', ' '], ['to', 'tə', ' '], ['the', 'ðə', ' '], ['House', 'hˈWs', ''], ['.', '.', '']]],
    untimedFrom: 3,
  },
];

const dir = path.dirname(fileURLToPath(import.meta.url));
mkdirSync(dir, { recursive: true });
for (const c of cases) writeFileSync(path.join(dir, `${c.name}.json`), `${JSON.stringify(record(c), null, 1)}\n`);
console.log(`wrote ${cases.length} fixtures to ${dir}`);
