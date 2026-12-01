// A stand-in for python/voice-worker/tts_worker.py that speaks the same protocol, so the Node client can be tested through the real
// child-process path without Kokoro. Start: `node fake-worker.mjs --home DIR --device cpu`.
//
// It "speaks" every word of the request text that has a letter or digit as a 200 ms sine burst: word k starts at 50 ms + 250 ms * k,
// and the token times it reports are exactly those. Behaviour is chosen by the test:
//   DIR/fake.json   {protocol, device, versions, fatal, noise}   read once at startup
//   words in the request text:
//     SLOW        250 ms before answering        ERROR       answer {ok:false}
//     CRASH-ONCE  exit(3) the first time ever    CRASH-ALWAYS exit(3) every time
//     HANG-ONCE   stay silent the first time ever (the client must time out and kill us)
//     BADDUR      report one duration too few    (proportional fallback)
// It logs to DIR/events.log (one JSON object per line: start, recv, done) and writes its pid to DIR/pid.
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const args = process.argv.slice(2);
const home = args[args.indexOf('--home') + 1];
const device = args[args.indexOf('--device') + 1];
const configFile = path.join(home, 'fake.json');
const config = existsSync(configFile) ? JSON.parse(readFileSync(configFile, 'utf8')) : {};
const log = (event) => appendFileSync(path.join(home, 'events.log'), `${JSON.stringify({ ...event, pid: process.pid })}\n`);
const once = (name) => {
  const marker = path.join(home, `${name}.marker`);
  if (existsSync(marker)) return false;
  writeFileSync(marker, '');
  return true;
};

const SR = 24000;

function floatWav(samples) {
  const data = Buffer.alloc(samples.length * 4);
  samples.forEach((v, i) => data.writeFloatLE(v, i * 4));
  const header = Buffer.alloc(12 + 24 + 12 + 8);
  header.write('RIFF', 0);
  header.writeUInt32LE(header.length - 8 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(3, 20); // IEEE float
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SR, 24);
  header.writeUInt32LE(SR * 4, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(32, 34);
  header.write('fact', 36);
  header.writeUInt32LE(4, 40);
  header.writeUInt32LE(samples.length, 44);
  header.write('data', 48);
  header.writeUInt32LE(data.length, 52);
  return Buffer.concat([header, data]);
}

function speak(request) {
  const words = request.text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)); // symbol-only words get no token, like misaki's punctuation
  const total = Math.round((0.05 + 0.25 * words.length + 0.05) * SR);
  const audio = new Float32Array(total);
  const tokens = words.map((word, k) => {
    const start = 0.05 + 0.25 * k;
    const from = Math.round(start * SR);
    const to = Math.round((start + 0.2) * SR);
    for (let i = from; i < to; i++) audio[i] = 0.3 * Math.sin((2 * Math.PI * (200 + 40 * k) * (i - from)) / SR);
    return { text: word, ws: k < words.length - 1 ? ' ' : '', start_ts: start, end_ts: start + 0.2, phonemes: 'x'.repeat(word.length) };
  });
  const nPs = tokens.reduce((n, t) => n + t.phonemes.length, 0) + Math.max(0, tokens.length - 1);
  const nDur = nPs + 2 - (request.text.includes('BADDUR') ? 1 : 0);
  return {
    audio,
    reply: {
      id: request.id,
      ok: true,
      sr: SR,
      samples: total,
      phonemes: tokens.map((t) => t.phonemes).join(' '),
      pred_dur: spread(total / 600, nDur), // sums to the audio length in 25 ms frames, like the real thing
      tokens,
      graphemes: request.text,
      chunks: [{ start: 0, samples: total, n_ps: nPs, n_dur: nDur }],
      rtf: 0.2,
    },
  };
}

/** `frames` split into `count` integers that add up to exactly `frames`. */
const spread = (frames, count) => Array.from({ length: count }, (_, i) => Math.floor(frames / count) + (i < frames % count ? 1 : 0));
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

log({ ev: 'start', args });
writeFileSync(path.join(home, 'pid'), String(process.pid));
process.stderr.write('fake worker: starting\n');
if (config.noise) process.stdout.write('Loading weights (this line is not JSON)\n');
if (config.fatal) {
  send({ event: 'fatal', error: config.fatal });
  process.exit(1);
}
send({ event: 'ready', protocol: config.protocol ?? 1, device: config.device ?? device, versions: config.versions ?? { kokoro: '0.9.4', torch: '2.5.1' } });

let chain = Promise.resolve();
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const request = JSON.parse(line);
  log({ ev: 'recv', id: request.id, request });
  chain = chain.then(async () => {
    const text = request.text;
    if (text.includes('CRASH-ALWAYS') || (text.includes('CRASH-ONCE') && once('crash'))) process.exit(3);
    if (text.includes('HANG-ONCE') && once('hang')) return new Promise(() => undefined); // never answers; later requests queue behind it
    if (text.includes('SLOW')) await sleep(250);
    if (config.noise) process.stdout.write('stray library output\n');
    if (text.includes('ERROR')) {
      send({ id: request.id, ok: false, error: 'fake failure' });
    } else {
      const { audio, reply } = speak(request);
      writeFileSync(`${request.out}.part`, floatWav(audio));
      renameSync(`${request.out}.part`, request.out);
      send(reply);
    }
    log({ ev: 'done', id: request.id });
  });
});
