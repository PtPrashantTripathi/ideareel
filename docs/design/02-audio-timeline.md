# Specialist B: Audio, timing and the timeline compiler

> Exported verbatim from the 2026-11-30 design pass (specialist output BEFORE integrator reconciliation; docs/DECISIONS.md and 04-integration.md record what changed).

## Summary

One storyboard line is one utterance and one cache entry. A TtsEngine adapter synthesizes it: Kokoro in a pinned py3.12 venv worker that speaks JSON lines, macOS say for dev/CI, whisper.cpp as optional QA and fallback aligner. The worker returns only raw facts (phoneme string, per-phoneme durations in 25 ms frames, token times). TypeScript derives script-word and phoneme times from them by character spans, then applies pitch, trim and calibration, and caches each stage by content hash.

A pure compiler turns storyboard + utterance facts + a catalog view into the ResolvedTimeline. It lays lines on an integer 30 fps grid where audio is the master clock (1600 samples per frame). Shots and transitions sit inside the silent gaps. It resolves word-anchored beats with a visual lead, builds viseme keyframes and ducking breakpoints, emits caption cues for both formats, and reports fit-to-target.

Mixing is done by Node-built, sample-accurate raw f32 stems (narration, music with duck/fade/loop, SFX). One ffmpeg graph then runs highpass, compressor, amix normalize=0, pre-limiter, two-pass linear loudnorm to -14 LUFS / -1.5 TP, and aresample to 48k. The result is a master WAV, muxed with the muted Remotion video (video stream copied, AAC 192k, +faststart, optional mov_text). ffmpeg 9.0.2 behaviours were verified live on this machine.

## Decisions

### Canonical word identity
- **Choice:** Display words (whitespace-split text) are the only index. Anchors, captions and timing all use it. 'Spoken' text is derived deterministically and keeps a char-span map back to each display word.
- **Why:** Avoids diffing text vs spoken. One display word can become several spoken tokens and still map 1:N exactly. Claude writes only text, plus rare per-word say overrides.
- **Rejected:** Claude emitting a separate spoken string, which needs fuzzy alignment between the two.

### Where word/phoneme times come from for Kokoro
- **Choice:** Worker returns raw ps + pred_dur + tokens. TypeScript accumulates pred_dur (25 ms/frame) into phoneme times and groups them into words by char spans. Token start_ts/end_ts are only a cross-check and fallback.
- **Why:** Source read: pred_dur has exactly one entry per phoneme char plus bos/eos. Gives phoneme-level times for visemes and tight word edges. Kokoro's own token intervals tile contiguously and include half the spaces.
- **Rejected:** Using start_ts/end_ts directly, which is coarse and has an unexplained -3 frame offset in the source.

### Pitch/age variety
- **Choice:** asetrate=<sr*ratio>,aresample=48000 plus Kokoro speed = tempo/ratio. Time scale is then exactly 1/ratio.
- **Why:** Exact, no atempo latency or artifacts; word and phone times scale linearly. ffmpeg here has no rubberband filter.
- **Rejected:** atempo chains or rubberband.

### Time grid
- **Choice:** All compiler math is integer frames/samples. Line starts are quantised up to a frame, so narration offsets are multiples of 1600 samples. Authored pauses use ceil.
- **Why:** Deterministic, trivially property-testable, sample-accurate placement. Costs at most 33 ms per line.
- **Rejected:** Float seconds throughout.

### Transitions vs speech
- **Choice:** The overlap window is centred in the silent gap between shots. The gap is extended (never the speech) when too small: need = holdOut + d + holdIn. Authored pause 0 with a hard cut stays continuous.
- **Why:** Transitions never obscure speech. TransitionSeries total = sum of durations minus overlaps (verified in docs).
- **Rejected:** Starting scenes mid-sentence or compressing narration.

### Ducking application
- **Choice:** Node computes breakpoints (frame, dB) and multiplies the music stem per sample while building it (also loop, fades). amultiply with a 48k envelope was verified working here, and is the documented fallback.
- **Why:** volume eval=frame was verified to run but is evaluated per audio frame (block-stepped). Doing it in Node keeps one pure, golden-testable mix plan and a trivial ffmpeg graph.
- **Rejected:** sidechaincompress (non-deterministic, reacts late); per-segment ffmpeg gains.

### Who mixes the final audio
- **Choice:** ffmpeg masters and muxes. Remotion renders video muted. Studio gets one preview WAV in a single <Audio>.
- **Why:** Two-pass loudnorm needs whole-signal measurement and can't run inside Remotion. Render once, remux for the second format. Fewer Chrome-side audio nodes.
- **Rejected:** Per-clip <Audio> with volume callbacks (per-frame granularity, no loudness gate).

### Stem I/O format
- **Choice:** Raw f32le at 48k (-f f32le -ar 48000 -ac N). Node never parses WAV; ffmpeg decodes anything once into the cache.
- **Why:** Verified: three process-substitution raw inputs through the full chain to AAC. Zero dependencies.
- **Rejected:** A WAV library, or many -i clip inputs with adelay.

### Loudness
- **Choice:** Pre-limiter, then two-pass loudnorm linear=true, then aresample=48000 (loudnorm outputs 192 kHz here, verified). Read normalization_type from pass 2. If not 'linear', apply plain volume gain plus alimiter. Gate with ebur128 on the final MP4.
- **Why:** Verified: linear mode silently falls back to dynamic when measured_LRA is 0 or LRA/TP can't be met.
- **Rejected:** Single-pass loudnorm (dynamic, pumps).

### One timeline for both formats
- **Choice:** Durations are format-independent. Only caption cues differ, so both format segmentations are emitted into the same timeline.json.
- **Why:** Second-format render needs no TTS or recompile.
- **Rejected:** Per-format timelines.

### Audio facts vs catalog manifest
- **Choice:** The audio indexer writes a sidecar of measured facts keyed by file sha256 (duration, LUFS, peak, onset). The catalog loader merges it.
- **Why:** Specialist C owns manifest fields; I don't redefine them.
- **Rejected:** Putting measurements into the manifest.

### Kokoro determinism
- **Choice:** torch.manual_seed(seed from key) before each inference; offline HF; pinned lock; device in the fingerprint; default device cpu pending spike S2.
- **Why:** Decoder uses torch.rand/randn_like (read in istftnet.py), so unseeded audio differs run to run. pred_dur is deterministic.
- **Rejected:** Relying on the cache alone.

### Dev/CI engine
- **Choice:** macOS say with proportional timing (syllable weights) and CMUdict viseme fallback. FakeTts (in-memory blips) for pure unit tests.
- **Why:** Zero install. Timing error is acceptable for tests, not for published videos.
- **Rejected:** Kokoro in CI.

### Short/long lines
- **Choice:** Never merge lines across speakers. Split lines over 35 words (or about 450 phoneme chars) at sentence, then comma, into pieces joined sample-exactly with a 120/250 ms gap. Warn on lines under 3 words.
- **Why:** VOICES.md: best at 100-200 tokens, weak under 10-20, rushes over 400.
- **Rejected:** Whole-paragraph synthesis.

## Contracts

```ts
// ===== @ideareel/timeline  (types + zod, no node deps; imported by compiler, audio, interpreter) =====
export const FPS = 30, SR = 48000, SPF = 1600;                 // SPF = SR/FPS
export type Frame = number;   // int >= 0, absolute from timeline start
export type Sample = number;  // int @48k
export type Shape = 'A'|'B'|'C'|'D'|'E'|'F'|'G'|'H'|'X';       // Rhubarb set
export type FormatId = '16:9' | '9:16';
export interface Diag { level:'info'|'warn'|'error'; code:string; msg:string; ref?:string }
export interface VoiceSpec {            // lives in the character manifest (C)
  kokoro?: { voice: string | { blend: {voice:string; weight:number}[] };
             tempo?: number;            // net speaking rate, default 1 (0.8-1.2)
             pitch?: number;            // resample ratio, default 1 (0.85-1.18)
             gainDb?: number };
  say?:    { voice: string; rate?: number };   // dev/CI
}

// ===== TTS adapter (engine-agnostic) =====
export interface TtsEngine {
  readonly id: string;
  readonly caps: { nativeWords:boolean; phones:'misaki'|'arpabet'|null; inlineIpa:boolean };
  fingerprint(): Promise<Record<string,string>>;   // versions, device, model revision -> cache key
  prepare(): Promise<void>;                        // idempotent warm-up
  synthesize(r: SynthRequest, o?:{signal?:AbortSignal; timeoutMs?:number}): Promise<SynthResult>;
  close(): Promise<void>;
}
export interface SynthRequest { key:string; marked:string; plain:string; voice:VoiceSpec;
                                lang:'en-US'|'en-GB'; seed:number; outWav:string }
export interface SynthResult  { wav:string; sr:number; samples:number;
                                words?:EngineWord[]; phones?:EnginePhone[];
                                meta:{rtf:number; degraded?:string[]} }
export interface EngineWord  { text:string; c0:number; c1:number; t0:number|null; t1:number|null } // char span in `plain`; sec in wav
export interface EnginePhone { s:string; t0:number; t1:number }

// ===== Python worker: JSON lines on stdin/stdout (one object per line; stderr = logs) =====
// -> {id,op:'synth',key,text:<marked>,lang:'a'|'b',voice:'af_heart'|{blend:[[name,w],..]},speed,seed,out}
// <- {id,ok:true,sr:24000,samples,chunks:[{ps,dur:int[],a0,toks:[{t,ws:0|1,ps,s:num|null,e:num|null}]}],ms:{g2p,infer}}
// <- {id,ok:false,err:{code:'E_VOICE'|'E_PS_LIMIT'|'E_OOM'|'E_INTERNAL',msg,retry:boolean}}
// other ops: ping, g2p{word}->{ps} (espeak->misaki IPA), shutdown.  Events: {ev:'ready',protocol:1,versions,device,sr}
// dur = pred_dur incl. bos/eos; a0 = chunk start in samples @24k; first synth after spawn waits for 'ready' (<=180 s).

// ===== Audio stage output consumed by the compiler =====
export interface UtteranceFacts {
  key:string; pcm:string;                 // f32le mono 48k, post pitch/trim
  samples:Sample; rmsDb:number; peakDb:number;
  words:{i:number; t0:Sample; t1:Sample; est?:boolean}[];       // i = display word index, relative to pcm
  phones?:{s:string; t0:Sample; t1:Sample}[]; alphabet?:'misaki'|'arpabet';
  timing:'native'|'whisper'|'proportional';
  qa?:{wer:number; status:'ok'|'flag'|'skipped'};
}

// ===== Compiler: pure function, no IO =====
export function compileTimeline(i:{ storyboard:Storyboard /*A*/; facts:Record<string,UtteranceFacts> /*by line id*/;
  catalog:CatalogView /*C*/; cfg:CompilerConfig; targetS:number }): { timeline:ResolvedTimeline; diags:Diag[] };
export interface CatalogView {
  voice(cast:string):VoiceSpec; shapes(cast:string):'AF'|'AH'|null;          // null = no rig
  transition(id:string):{frames:number; sfx?:string};
  timing(shot:ShotIn):{leadIn:number; min:number; tail:number; beatTail:number};
  music(id:string):AudioFacts&{gainDb?:number; loop:'seamless'|'xfade'};
  sfx(id:string):AudioFacts&{onsetMs:number; gainDb?:number};
}
export interface AudioFacts { file:string; sha256:string; samples:Sample; lufs:number; peakDb:number; license:string }
export interface CompilerConfig {   // defaults in frames @30
  leadIn:9; tail:36; holdIn:6; holdOut:6; gapMs:{line:250; shot:450; scene:700}; pauseClampMs:[0,3000];
  lead:{pose:3; expr:3; reveal:3; emphasis:2; camera:4; sfx:0}; visemeLead:1;
  duck:{db:-8; pre:5; rel:12; merge:24}; music:{stemLufs:-28; fadeIn:15; xfade:48};
  narration:{rmsDb:-20; maxGainDb:8; fadeInMs:6; fadeOutMs:25}; sfxPeakDb:-12;
  captions:Record<FormatId,{maxLines:number; maxChars:number; maxCps:20; minFrames:24; maxFrames:180}>; // 16:9 {2,42}; 9:16 {3,26}
  silentShotMax:150;
}
// Storyboard fields I consume (A owns the schema): see interfaceRequests.

// ===== ResolvedTimeline (renderer-agnostic JSON) =====
export interface ResolvedTimeline {
  schema:'ideareel.timeline/1'; key:string;                       // sha256(storyboard, catalog digest, facts keys, cfg, compiler version)
  fps:30; sr:48000; totalFrames:Frame;
  scenes:{id:string; from:Frame; frames:number; bg:string; template?:string; shotIds:string[]}[];
  shots:ResolvedShot[]; audio:AudioPlan;
  visemes:Record<string,[Frame,Shape][]>;   // cast id -> keyframes: shape holds from frame until next key; first key [0,'X']
  captions:{ words:CapWord[]; cues:Record<FormatId,CapCue[]> };
  fit:FitReport; diagnostics:Diag[];
}
export interface ResolvedShot {
  id:string; sceneId:string; from:Frame; frames:number;           // full extent incl. overlaps
  transitionIn?:{id:string; frames:number};                       // overlaps previous shot's last `frames`; absent = hard cut
  contentFrom:Frame; contentTo:Frame;                             // = from+transitionIn.frames .. from+frames-nextOverlap
  body:unknown;                                                   // Storyboard shot minus lines/beats/audio/enter, untouched
  lines:{id:string; cast:string; text:string; from:Frame; to:Frame;
         words:{i:number; text:string; from:Frame; to:Frame; est?:boolean}[]}[];
  beats:{at:Frame; do:unknown; src:'word'|'shot_ms'|'spread'; anchor?:{line:string; word:number}}[];
}
export interface AudioPlan {
  totalSamples:Sample;                                            // = totalFrames*1600
  previewMix?:string;                                             // wav for Studio <Audio>
  narration:{line:string; cast:string; file:string; offset:Sample; length:Sample; gainDb:number}[];  // offset % 1600 == 0
  music:{asset:string; file:string; from:Frame; to:Frame; gainDb:number; loop:'none'|'seamless'|'xfade';
         xfadeFrames:number; fadeInFrames:number; fadeOutFrames:number; duck:boolean}[];
  duck:[Frame,number][];                                          // piecewise-linear dB (<=0) multiplier on music between points
  sfx:{asset:string; file:string; offset:Sample; gainDb:number; src:string}[];
  master:{lufs:-14; tp:-1.5};
}
export interface CapWord { i:number; line:string; text:string; from:Frame; to:Frame }
export interface CapCue  { n:number; from:Frame; to:Frame; lines:string[]; w:[number,number]; cast:string }  // w = index range into captions.words
export interface FitReport { targetS:number; actualS:number; devPct:number; status:'ok'|'trim'|'expand'|'out_of_range';
  deltaWords:number; scenes:{id:string; frames:number; words:number}[]; order:string[] }  // order = scenes to edit first
```
Output files: timeline.json, narration/music/sfx .f32 stems, preview.wav, master.wav, <slug>.<16x9|9x16>.srt/.vtt, credits-audio.json (ids used).

## Design

## 0. Pipeline (each stage content-addressed, one CLI verb each)
storyboard.json -> text-prep -> synth (k1) -> pcm (k2) -> align (k3) -> [qa] -> compile (pure) -> timeline.json -> stems -> preview.wav / master.wav -> mux with the muted Remotion mp4.
- `ideareel setup voice|whisper`, `voice [--engine kokoro|say] [--qa] [--only <line>]`, `compile`, `mix --preview|--final`, `captions`, `assets index-audio [dir]`, `doctor --audio [--bench]`.
- Cache lives in `.ideareel/cache` (gitignored, atomic tmp+rename):
  - `tts/<k1>.wav|json`: k1 = sha256 of canonical JSON {engine fingerprint, voice synth params (voice/blend, kokoro speed, lang), marked text, seed}.
  - `pcm/<k2>.f32|json`: k2 = k1 + pitch ratio + trim params + ffmpeg version. Holds samples, gated RMS, peak, trim offset, time scale.
  - `align/<k3>.json`: k3 = k2 + plain text + word-span map + aligner id. Holds script-word and phone times.
  - `qa/<k2>.<whisperModel>.json`.
  - Per-line RMS gain and pauses are applied at mix/compile time, so editing them never re-synthesizes.

## 1. Facts verified this session
Kokoro and misaki (source on main) and ffmpeg 9.0.2 (live runs).
- **Kokoro 0.9.4:**
  - KPipeline prints a WARNING to stdout when repo_id is omitted. Pass repo_id='hexgrad/Kokoro-82M' and guard fd 1.
  - `pipeline(text, voice, speed, split_pattern)` yields Result{graphemes, phonemes, tokens, output{audio, pred_dur}}. English output is chunked at 510 phoneme chars (waterfall '!.?…' then ':;' then ',—').
  - 24 kHz audio. One pred_dur int per model id [0, phoneme chars..., 0]; frame = 25 ms (÷40). Speed divides durations (min 1 frame). Phoneme chars missing from the vocab are silently filtered, so check len(dur)==len(ps)+2.
  - join_timestamps: divisor 80, first token starts at (dur[0]-3) frames, tokens tile contiguously, start_ts can stay None.
  - Voice 'a,b' averages tensors. A FloatTensor can be passed, so weighted blends work. Use lang_code 'a' and 'b' pipelines sharing one KModel.
  - Decoder uses torch.rand/randn_like, so seed it.
  - misaki G2P auto-runs `spacy.cli.download('en_core_web_sm')` on first use, so pre-seed it.
  - PyPI kokoro 0.9.4 needs Python >=3.10,<3.13; deps are unpinned, so freeze a lock.
  - VOICES.md: best at 100-200 tokens, weak under 10-20, rushes over 400.
- **misaki tokens:** one token per whitespace word with punctuation as separate tokens (contractions and hyphenated words merged). Digits stay one token; misaki expands numbers, currency, ordinals and years itself. Inline `[w](/IPA/)` is stripped by preprocess, so char spans refer to the markup-free text. Its IPA uses A I O W Y diphthong letters, ʤ ʧ ɹ, and T for flap.
- **ffmpeg 9.0.2:**
  - Present: amultiply, amix (normalize option), loudnorm (linear, measured_*), volume (eval=frame), acompressor, alimiter, highpass, pan, aformat, aresample, apad, afade, ebur128 (peak=true), asetrate, atempo, mov_text, srt, webvtt.
  - Absent: rubberband, drawtext, subtitles.
  - loudnorm outputs 192 kHz. Linear mode needs measured_LRA != 0 and passes only when LRA and TP are met; pass-2 JSON says "linear" or "dynamic".
  - alimiter has `level` (auto-level) on by default, so set level=0.
  - ffmpeg stderr JSON contains \r.
  - Raw f32le inputs via `-f f32le -ar 48000 -ac N -i` work, including `<(...)` pipes. The full chain to AAC ran.
- **whisper-cli `-ojf`:** transcription[].offsets{from,to} in ms, tokens with p and t_dtw. `-ml 1 -sow` gives word segments (confirm in S9). Brew formula is whisper.cpp 1.9.5.
- **say man page:** `-v -r -o file --file-format=WAVE --data-format=LEI16@24000 -f -`.

## 2. TTS worker (python/voice-worker/tts_worker.py)
- Spawned once per CLI run: `~/.ideareel/venv/bin/python tts_worker.py`.
- Env: HF_HOME=~/.ideareel/hf, HF_HUB_OFFLINE=1, PYTORCH_ENABLE_MPS_FALLBACK=1 (only used if device=mps), TOKENIZERS_PARALLELISM=false.
- Startup: dup fd 1 for the protocol, then point sys.stdout at stderr. Load KModel once, build 'a' and 'b' pipelines, run one warm-up synth, emit `ready`.
- Per synth: seed torch, resolve the voice (cache single/blended tensors), call `pipeline(text, voice, speed, split_pattern=None)`, concatenate chunks (a0 in exact samples), write float WAV via soundfile, reply with raw facts only. Everything derived stays in TypeScript, so it is golden-testable from recorded JSON.
- Client:
  - Pipelines up to 4 requests (worker is sequential but never idles).
  - Timeout = max(30 s, 8 s + 1.5 s per word). First request waits up to 180 s for `ready`.
  - Timeout or crash: SIGKILL, respawn (max 2 per run, 1 s then 2 s backoff), resend in-flight ids (idempotent, atomic outputs). Third failure: E_TTS_WORKER.
  - Mismatched `protocol` refuses to run. stderr goes to `.ideareel/logs/tts-worker.log`.
- Setup (`ideareel setup voice`, shows sizes and asks first):
  1. `/opt/homebrew/bin/python3.12 -m venv ~/.ideareel/venv`
  2. `~/.ideareel/venv/bin/python -m pip install -U pip` (misaki needs pip>=25.0.1)
  3. `pip install -r python/voice-worker/requirements.lock.txt` (first time: `pip install 'kokoro==0.9.4' 'misaki[en]==0.9.4' soundfile`, then `pip freeze` into the lock)
  4. `python -m spacy download en_core_web_sm`
  5. `python python/voice-worker/prefetch.py` (snapshot_download of hexgrad/Kokoro-82M plus the cast voices; records the snapshot sha in voice.lock.json)
  6. `python tts_worker.py --selftest` (prints RTF, device, versions)
- **say engine:** `say -v V -r R --file-format=WAVE --data-format=LEI16@24000 -o tmp.wav -f -` with text on stdin and `[[` stripped. No phones.
  - Proportional word times: weight = syllables + 0.1*letters; trailing comma/period carves pause weight (1.5/2.5) from the word's tail; spread over the energy-trimmed speech interval.
  - Viseme fallback: CMUdict (cmu-pronouncing-dictionary 3.0.0, ISC, ESM, 4.7 MB; verified via npm view) split by class weights (vowel 3, diphthong 4, nasal/liquid/glide 2, fricative 1.5, stop 1); OOV by letter rules.
- **whisper.cpp (optional):** `brew install whisper-cpp`, models in ~/.ideareel/whisper (base.en for QA, small.en for aligning). Run `ffmpeg -i x -ar 16000 -ac 1 -c:a pcm_s16le` then `whisper-cli -m M -f x16.wav -l en -ml 1 -sow -nt -np -ojf -of P`.
- **Voice casting:** speed = tempo/pitch.
  - Narrator: af_heart, tempo 1.0 (grade A).
  - Hero: am_puck or am_michael, tempo 1.05 (C+).
  - Mascot: af_sarah, pitch 1.14, tempo 1.05.
  - Elder: bm_george, pitch 0.9, tempo 0.92.
  - British host: bf_emma.
  - Gruff: blend am_michael 0.5 + bm_george 0.5, pitch 0.88.
  - Distinguishability comes from gender x accent (4 base voices), then pitch ±12-15% and tempo. Final choice by ear (S8).
  - `say` dev map in the manifest: Samantha, Daniel, Ralph, Kathy, Junior, Fred.

## 3. Text preparation
- Display words: whitespace-split, shared `splitDisplayWords` exported from @ideareel/timeline for A's anchor validator. Symbol-only words are timed but never anchor targets.
- Lexicon `pronunciations.yaml` (project overrides assets default): `"SQL":{say:"sequel"}`, `"Nginx":{ipa:"ˈɛnʤɪnˌɛks"}`. Kokoro gets `[word](/ipa/)` (misaki alphabet) when ipa exists, else `say`; say gets `say`. Applied per display word, so spans stay mapped.
- Rule order: Claude's `say[]` override, lexicon, acronym (ALL-CAPS 2-5 letters not allow-listed: spaced letters, Kokoro via a LETTER_IPA table), symbol expansion (& -> and, % -> percent, → -> to), numbers left to the engine (misaki/say handle them).
- Strip markup, markdown links, `[[`; collapse whitespace. `plain` = marked text with IPA markup removed.
- Chunking is described in the decisions (pieces keyed separately, joined with exact sample offsets). `pause_after_ms` is never baked into audio.
- Per-line level: gated RMS (gate -50 dBFS) to -20 dBFS, gain clamped ±8 dB plus voice gainDb, peak guard -1 dBFS. Clips get 6 ms fade-in and 25 ms fade-out when stemmed.
- Trim: leading silence to 20 ms before the -48 dBFS onset, tail to 60 ms after last activity (offsets stored, times shifted).

## 4. Timing, QA
- Details in algorithms. Calibration bias (ms) from spike S3 lives in voice.lock.json and is added to native times.
- QA loop: base.en, mask digit tokens, flag WER > 0.15 or a missing content word. Retry 1: acronym/respell. Retry 2: espeak IPA via worker `g2p`. Then surface in the review report (lines under 3 words skipped).

## 5. Mix and master (stems built in Node)
- **Stems:** narration.f32 (mono), sfx.f32 (mono), music.f32 (stereo; segment loop/xfade, fades, duck multiply). All exactly totalFrames*1600 samples.
- **Graph MIX:**
  `[0:a]highpass=f=70,acompressor=threshold=0.1:ratio=2.5:attack=10:release=150,pan=stereo|c0=c0|c1=c0[n];[2:a]pan=stereo|c0=c0|c1=c0[s];[n][1:a][s]amix=inputs=3:normalize=0:duration=longest:dropout_transition=0,alimiter=limit=0.5:level=0:attack=5:release=50[mix]`
- **Inputs:** `-f f32le -ar 48000 -ac 1 -i narration.f32 -f f32le -ar 48000 -ac 2 -i music.f32 -f f32le -ar 48000 -ac 1 -i sfx.f32`.
- **Pass 1:** `-filter_complex "MIX;[mix]loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json[o]" -map "[o]" -f null -`. Parse the last {...} of stderr after stripping \r.
- **Pass 2:** same graph with `loudnorm=I=-14:TP=-1.5:LRA=11:measured_I=..:measured_LRA=..:measured_TP=..:measured_thresh=..:offset=..:linear=true:print_format=json,aresample=48000`, then `-c:a pcm_s24le master.wav`. If normalization_type != linear: `volume=<-14-input_i>dB,alimiter=limit=0.84:level=0`.
- **Preview:** same graph minus loudnorm, `volume=+4dB`, `-c:a pcm_s16le preview.wav` (under 1 s once stems are cached).
- **Mux:** `ffmpeg -i video.mp4 -i master.wav [-i subs.srt] -map 0:v -map 1:a [-map 2:s] -c:v copy -c:a aac -b:a 192k -ar 48000 -ac 2 [-c:s mov_text -metadata:s:s:0 language=eng] -movflags +faststart out.mp4`.
- **Gate:** `ffmpeg -i out.mp4 -vn -af ebur128=peak=true -f null -`. Fail if |I+14| > 1.0 LU or true peak > -1.0 dBTP; warn above 0.5 LU. One automatic retry lowers the pre-limiter by 1 dB. Also fail if |videoDur-audioDur| > 1 frame (ffprobe).
- **Levels:** music stem target -28 LUFS (gain = target - indexed LUFS, clamp ±18 dB), duck -8 dB under speech, SFX peaks -12 dBFS.

## 6. Captions
- Rules in the algorithms field. SRT `HH:MM:SS,mmm`, VTT `.mmm` after a WEBVTT header. ms = floor((frame*1000+15)/30). Files named `<slug>.16x9.srt` etc. Remotion draws burned-in captions from `captions.cues[format]` and per-word frames for karaoke.

## 7. Music/SFX library
- Sidecar `audio-index.json` keyed by sha256: ffprobe duration/rate/channels, ebur128 I/LRA/true peak, onset ms (first 5 ms window above -40 dBFS), loop-seam check.
- `assets index-audio ~/.ideareel/user-assets/music ./user-assets/music` creates stub entries: license `LicenseRef-user`, redistributable false. Moods and energy go in an `index.yaml` beside the files.
- Starter set: about 12 CC0 beds and about 20 procedural SFX from a seeded Node generator (tools/gen-sfx.ts) plus about 20 Kenney CC0. Fetch scripts verify sha256.
- Allow-list for audio: CC0-1.0, CC-BY-4.0 (credited), procedural, user. Credits come from ids used in the timeline.

### Critical Files for Implementation
- packages/timeline/src/index.ts
- packages/compiler/src/compile.ts
- packages/audio/src/tts/kokoro.ts and python/voice-worker/tts_worker.py
- packages/audio/src/mix/master.ts
- packages/audio/src/align/words.ts

## Algorithms

## A. Kokoro script-word and phone timing
1. Per chunk, ps chars map to dur[1..n]. Check len(dur)==len(ps)+2 and |Σdur·0.025 − len(audio)/24000| ≤ 25 ms.
   - Phone k spans cumulative frames from origin dur[0] frames (model accounting) + biasMs.
   - If the check passes and Σ differs from the audio length by ≤ 3%, scale all times by audioSec/(Σdur·0.025).
   - If the check fails: mark degraded and use Kokoro's own token s/e. If that is also missing: proportional.
2. Token char spans: sequential indexOf of tok.t in `plain` from a cursor (≤ 3 whitespace chars between tokens). Each token also records its ps offset (cumulative token.ps + 1 per space).
3. A display word owns the tokens whose c0 lies in its span. Word t0/t1 = first/last non-space, non-stress phone of those tokens (tight, excluding inter-word space frames). Punctuation tokens only create pauses.
   - Symbol-only words: estimated, splitting the neighbouring gap.
   - Words with null times: linear by chars between known neighbours.
4. Multi-chunk and pieces: global t = a0/24000 + t, where a0 is the exact sum of previous audio lengths in samples (never the pred_dur sum).
5. Final time: t' = t·scale/pitch − trimStart + bias, then round to samples @48k.
6. Sanity: first-phone start vs energy onset differing by more than 120 ms sets TIMING_SUSPECT. Fall back to whisper alignment if installed.

## B. Whisper/ASR fallback mapping
- Normalise (lowercase, strip edge punctuation, mask digit tokens), then Needleman-Wunsch of script words vs ASR words.
  - Match cost 0; edit distance ≤ 2 cost 0.5; gap cost 1; ties prefer the diagonal.
  - Matched script words take ASR offsets; unmatched ones interpolate by chars between matched neighbours.
  - Under 70% matched means unreliable: proportional timing plus a flag.
- Phones for fallback engines come from CMUdict split inside each word's interval.

## C. Viseme track (per rigged speaker, 30 fps)
1. Phones to shapes (misaki):
   - A: p b m. G: f v. F: w u ʊ. E: ɔ ɜ ɹ. D: ɑ ɒ.
   - C: ɛ æ ʌ ə a ᵊ ᵻ. B: ɪ i and every other consonant (k g ɡ t d T n s z ʃ ʒ ʤ ʧ θ ð j h ŋ).
   - l: H if ≥ 3 frames, else C.
   - Diphthongs split 55/45: A→[C,B], I→[D,B], W→[D,F], Y→[E,B], O→[E,F], Q→[C,F].
   - Stress marks fold into the next phone. ː lengthens the previous phone.
   - ARPAbet table mirrors this (P B M→A, F V→G, W UW OW→F, AO ER R→E, AA→D, AE EH AH→C, IY IH→B, AY→[D,B], AW→[D,F], OY→[E,B], EY→[C,B]).
   - If the rig lacks G/H: G→B, H→C before smoothing.
2. Spaces are continuation. Punctuation or gaps ≥ 5 frames (150 ms) are X; shorter gaps hold the previous shape.
3. Frame f shows the phone active at time (f + lead + 0.5)/30, lead = 1 frame, so the mouth precedes the sound.
4. Closures: any A or G phone shorter than 1.5 frames forces its shape onto its centre frame.
5. Min hold 2 frames (A/G may be 1); shorter runs merge into the longer neighbour, ties to the next.
6. Rhubarb transitions: (A|B)→D inserts one C frame; (C|D)→F inserts one E frame (only if the previous run ≥ 3 frames).
7. X before first onset minus lead and after the line end (+1 frame). Merge repeats; emit [frame, shape] only on change. First key is [0,'X'].

## D. Compiler (all integer; fc(ms)=⌊(ms·30+999)/1000⌋; lineFrames=⌈samples/1600⌉; word from=⌊abs t0/1600⌋, to=max(from+1, ⌈abs t1/1600⌉))
1. Per shot s: holdIn_s = max(cfg, catalog.leadIn), holdOut_s = max(cfg, catalog.tail), min_s, d_s = transition frames entering s (0 for first/cut). Shorten d_s so d_s ≤ min(min_{s-1}, min_s) − 1 (TRANSITION_SHORTENED).
2. Lines: S_j = E_{j-1} + fc(a ?? default), where a = authored pause_after_ms (clamped) and default = 250 ms within a shot. E_j = S_j + lineFrames. Narration offset = S_j·1600.
   - First shot: from=0, S_first = max(leadIn, holdIn_0).
   - Line-less shot: S = from + d_in + holdIn; E = S + max(hint, min − d_in − holdIn − holdOut).
3. Boundary s→s+1 with d=d_{s+1}, authored a (or default 450 ms shot / 700 ms scene):
   - cont = (a==0 && d==0). need = cont ? 0 : holdOut_s + d + holdIn_{s+1}.
   - G = max(a ?? default, need). Emit GAP_EXTENDED when a was set and G > a.
   - end_s = E_s + holdOut_s + ⌊(G − need)/2⌋ + d.
   - Resolve shot s's beats first (they reference only its own lines). Then end_s = max(end_s, from_s + min_s, from_s + d_in + d + 1, lastBeat_s + beatTail).
   - from_{s+1} = end_s − d.
   - S_{s+1} = cont ? max(E_s, end_s) : max(E_s + G, end_s + holdIn_{s+1}).
4. Last shot: end = max(E_last + tail, minEnd). totalFrames = end. TransitionSeries total = Σframes − Σd = this end.
5. Beats:
   - word anchor: frame = ⌊wordStart or wordEnd (per edge)⌋ + ⌈offset_ms·0.03⌉ − lead[act]. shot_ms: contentFrom + ⌈ms·0.03⌉. No `at`: spread evenly over [contentFrom, E_last].
   - Quoted word is normalised and matched; nth defaults to 1. If out of range or not found, clamp or nearest and emit ANCHOR_CLAMPED. Several matches with no nth: ANCHOR_AMBIGUOUS (info).
   - Clamp to [contentFrom, contentTo). Keep authored order; stable sort by (at, index).
6. SFX: beat sfx, shot `audio[]`, and transition sfx (at from_{s+1}). offset = max(0, at·1600 − onsetMs·48). Dedupe same asset within 2 frames.
7. Ducking: speech spans [S_j, E_j] merged when gap < 24 frames. For each span emit (a−5,0), (a,−8), (b,−8), (b+12,0), clamped to [0,N]. Merge threshold 24 > pre+rel 17, so ramps never overlap. Music fadeIn 15 frames, fadeOut = tail. Node renders the sample envelope by linear interpolation in dB between breakpoints.
8. Captions per format (CaptionCue):
   - Break before a word if the previous word ends a sentence and the cue has ≥ 2 words, the gap ≥ 9 frames, the speaker changed, or lines/maxFrames would be exceeded. Prefer comma/semicolon/colon, else the word nearest the middle, never leaving a 1-word orphan.
   - Greedy wrap to maxChars, then rebalance.
   - from = firstWord − 2, to = lastWord + 6; clamp to neighbours with a 1-frame gap; extend to minFrames; extend to satisfy ≤ 20 chars/s when room exists, else warn.
9. Fit: actualS = N/30. status out_of_range if outside [60,180]; trim/expand if |actual−target|/target > 15%. deltaWords = round(Δs · measured wpm/60). order = scenes by frames (desc for trim, asc for expand). Orchestrator re-prompts only those scenes (max 2 loops); a pre-TTS estimator uses the same gap rules at 145 wpm.
10. key = sha256(canonical JSON with sorted keys). No clocks or randomness.

## Files and packages

- packages/timeline (@ideareel/timeline): ResolvedTimeline/VoiceSpec/Shape zod+types, frame/sample/ms helpers, splitDisplayWords
- packages/compiler (@ideareel/compiler): compileTimeline, estimateSeconds, captions segmentation, viseme builder (pure, no IO)
- packages/audio (@ideareel/audio): text/ (normalise, lexicon, chunk), tts/ (engine iface, kokoro client, say, fake), align/ (map, whisper, wer), pcm/ (decode via ffmpeg, trim, rms, pitch), mix/ (stems, duck, graph builder, master, gate, preview), captions/ (srt, vtt), library/ (index-audio)
- python/voice-worker/: tts_worker.py, prefetch.py, requirements.in, requirements.lock.txt
- assets/pronunciations.yaml and project ./pronunciations.yaml
- assets/audio/ music + sfx (layout owned by C) and tools/gen-sfx.ts (seeded procedural SFX)
- fixtures/audio/: recorded kokoro worker responses (JSON, no audio), say timing fixtures, golden timeline/caption/viseme JSON
- ~/.ideareel/ (user home, deletable): venv/, hf/, whisper/, user-assets/music/; voice.lock.json (model snapshot sha, bias ms, device)
- cli verbs (owned by the CLI package): setup voice|whisper, voice, compile, mix, captions, assets index-audio, doctor --audio

## Testing

- Compiler property tests (fast-check, FakeTts facts, no ffmpeg), invariants:
- I1 all frames/samples are integers >= 0; narration offsets % 1600 == 0; totalSamples == totalFrames*1600.
- I2 shot[0].from==0; shot[i].from == shot[i-1].from + frames - transitionIn.frames; last shot end == totalFrames; scenes tile shots.
- I3 each shot frames >= max(catalog min, d_in + d_out + 1); transitions ≤ min(adjacent frames); in/out overlap regions of one shot are disjoint.
- I4 narration clips never overlap; gap between consecutive lines >= fc(authored pause); total is non-decreasing when any pause increases.
- I5 every line lies in exactly one shot's content window except authored-continuous cuts; speech never starts inside a transition window.
- I6 word frames monotone within a line, inside [line.from, line.to], to > from; every display word present exactly once.
- I7 anchored beat frame == word frame + offset − lead before clamping; beats stay in the content window; same-anchor beats keep authored order.
- I8 viseme keys strictly increasing, first [0,'X'], no consecutive duplicates, only allowed shapes, non-X only within [line.from − lead, line.to + 1], runs >= 2 frames except A/G.
- I9 duck points sorted, dB in [−8,0], exactly −8 inside every narration clip, 0 beyond 24 frames from speech.
- I10 determinism: two compiles byte-identical; unaffected by Map insertion order; no format-specific data except captions.cues.
- I11 captions: cues ordered, non-overlapping, ≤ maxLines×maxChars per format, concatenated cue words == all display words.
- Golden tests: recorded Kokoro worker JSON -> word/phone times and viseme keyframes (byte-exact JSON); ffmpeg graph/command strings; SRT/VTT output; text-prep table (acronyms, lexicon, symbols).
- Integration (needs ffmpeg): synthetic stems -> master -> ebur128 within I −14 ± 0.5 LU and TP ≤ −1.5; asserts normalization_type 'linear' on speech-like input.
- say tests gated by IDEAREEL_TEST_SAY=1 (structural only: monotone word times, duration plausible, cache hit on rerun, one-line edit re-synthesizes exactly one line).
- Protocol test: fake worker script that crashes/hangs/prints to stdout; assert respawn, resend, timeout and stdout-guard behaviour.

## Milestone slices

### M0 smoke (audio part)

Work:
- doctor --audio: required ffmpeg filters/encoders, ffprobe, say voices, disk
- spikes S6, S7, S9, S10 (no downloads)
- @ideareel/timeline types + frame helpers

Acceptance:
- doctor reports all required filters present
- synthetic 3-minute mix measures I −14 ± 0.5 and TP ≤ −1.5, normalization_type linear

### M1 explainer end-to-end with say

Work:
- text-prep, FakeTts + say engine, pcm stage, proportional timing
- compileTimeline (layout, transitions, beats, duck, captions) + property tests
- stem builder, preview.wav, master, mux, SRT/VTT, fit report

Acceptance:
- a 90 s explainer storyboard fixture yields mp4 audio at −14 ± 1 LU, TP ≤ −1
- SRT valid in both formats
- property tests green
- editing one line re-synthesizes one line

### M2 real voice (needs user approval for downloads)

Work:
- setup voice, worker + client, Kokoro adapter, word/phone mapping, calibration, cache keys
- whisper setup and QA loop (optional)
- voice cast samples

Acceptance:
- S1-S4 pass
- same fixture reuses cache when only one line changes
- recorded-JSON golden tests added

### M3 character rig support (early, explicit)

Work:
- viseme builder + tables, per-speaker tracks, rig shape support (AF/AH)
- interpreter contract check with C (keyframes, previewMix)
- viseme eyeball harness

Acceptance:
- S5 passes with lead 1-2 frames
- golden viseme JSON
- a dialogue fixture compiles with two speakers

### M4 music, SFX, ducking

Work:
- audio index, starter library, music stem (loop/xfade/fades/duck), SFX placement, credits ids
- preview vs final mix parity checks

Acceptance:
- ducking property I9 holds
- music never longer than totalFrames
- credits list only used assets
- gate passes on a music-heavy fixture

### M5 hardening

Work:
- 9:16 caption tuning with C
- fit loop contract with A
- error diagnostics in the review report
- cache gc

Acceptance:
- both formats render from one timeline.json with no new TTS
- fit report drives a re-prompt that converges in ≤ 2 loops on the fixtures

## Spikes

### S1: python3.12 venv bootstrap size/time for kokoro 0.9.4 + misaki[en] + spaCy model
- **How:** After user approval, run the setup sequence into a throwaway ~/.ideareel; record wall time, du of venv + hf cache, pip freeze, then the selftest.
- **Pass:** Completes in under 15 min, venv under 3 GB, `import kokoro` and a Hello synth succeed offline afterwards (HF_HUB_OFFLINE=1).
- **If it fails:** Pin torch CPU wheel. Else kokoro-onnx or sherpa-onnx-node with whisper alignment (lose native phones, use CMUdict visemes).

### S2: Kokoro real-time factor on this Mac, cpu vs mps
- **How:** Synthesize 10 lines (20-30 words) per device, 3 runs, via the worker. RTF = wall/audio seconds.
- **Pass:** RTF ≤ 0.5 on at least one device (3-minute video synthesizes in ≤ 90 s). Same key twice gives identical wav sha256 on the chosen device.
- **If it fails:** Use the other device; accept non-bit-exact audio (cache remains source of truth); else ONNX runtime.

### S3: Kokoro timing accuracy vs whisper.cpp and the waveform
- **How:** 20 lines: compare pred_dur-derived word starts to whisper -ml 1 starts and energy onsets; also check len(audio) vs Σdur·600 and token-vs-pred_dur starts. Fit a global bias.
- **Pass:** After one global bias, median |Δ| ≤ 60 ms and p95 ≤ 120 ms; len(audio) within ±600 samples of Σdur·600.
- **If it fails:** Whisper-aligned times as primary (diff mapping), or per-voice bias; evaluate Qwen3-ForcedAligner.

### S4: token to script-word mapping coverage
- **How:** 200-sentence corpus (numbers, $, %, acronyms, contractions, hyphens, quotes, dialogue) through plain-text span mapping.
- **Pass:** At least 99.5% of display words timed without interpolation; zero non-monotone words; short lines (under 3 words) listed with subjective quality.
- **If it fails:** Interpolate more aggressively and extend the normaliser/lexicon; if short lines sound bad, add the merge-and-split trick.

### S5: viseme sync eyeball
- **How:** Mouth-card strip (placeholder rig) at 30 fps over a 10-s clip in Studio; try lead 0/1/2 and min-hold 2/3.
- **Pass:** User judges sync natural at lead 1 or 2; no flicker; closures visible on p/b/m.
- **If it fails:** Retune table and smoothing; optional Rhubarb backend (arm64 unverified).

### S6: full mix chain and loudness gate on this ffmpeg
- **How:** Synthetic stems (speech-like with LRA > 0) -> graph -> pass 1/2 -> ebur128 on the MP4. Also confirm the amultiply fallback and the 192 kHz loudnorm output.
- **Pass:** I −14 ± 0.5 LU, TP ≤ −1.5 dBTP (≤ −1.0 after AAC), normalization_type linear. Already seen live: raw f32le inputs, amix normalize=0, linear mode with LRA 6, 192 kHz output.
- **If it fails:** Plain volume gain plus alimiter path.

### S7: say proportional timing error
- **How:** 10 lines through say and whisper base.en; compare per-word starts.
- **Pass:** Median error ≤ 250 ms (CI/dev only).
- **If it fails:** Use whisper alignment for say fixtures.

### S8: voice cast distinguishability
- **How:** Render a 10-line dialogue with 6 candidate specs (blends, pitch ratios) and listen.
- **Pass:** User can tell any two apart; no artifacts at pitch ratios used.
- **If it fails:** Narrow the pitch range; add Kitten TTS cast pack later.

### S9: whisper-cli install and JSON shape
- **How:** After user approval, brew install whisper-cpp, fetch base.en, run on a Kokoro wav with -ml 1 -sow -ojf.
- **Pass:** One word per transcription entry with offsets in ms; runs on Metal; under 5 s per line.
- **If it fails:** Skip QA, rely on native timestamps.

### S10: A/V sync after mux
- **How:** Mux a 3-minute test video with master.wav; ffprobe stream start times and durations.
- **Pass:** Audio start offset and duration difference both under 1 frame (33 ms).
- **If it fails:** Pad/trim master by the measured AAC delay; or mux with -itsoffset.

## Risks

- [medium] Kokoro timing offset or drift (source has an unexplained -3 frame start; unknown-phoneme filtering misaligns pred_dur). - len(dur) check, audio-length check, onset sanity, global bias from S3, fallback chain token times -> whisper -> proportional, all flagged in diagnostics.
- [medium] Torch install is huge or slow; spaCy model and HF weights need network at setup; renders fail offline. - Explicit approval step, pre-seed everything in setup, HF_HUB_OFFLINE=1 at render, lock file, doctor checks.
- [medium] LLM miscounts or misquotes anchor words. - Quoted-word anchors resolved by me, nth and clamp fallbacks, diagnostics, spread fallback for missing anchors.
- [low] loudnorm silently drops to dynamic mode. - Check normalization_type, plain-gain fallback, gate on the final MP4 with one automatic retry.
- [medium] Kokoro male and short-line quality is weak (C+ grade, weak under 10-20 tokens). - Blends/pitch for variety, QA loop, warn on lines under 3 words, Kitten TTS pack later.
- [low] MPS/CPU outputs are not bit-identical across devices or torch versions, which could invalidate cache assumptions. - Device and torch versions are in the fingerprint; seed per key; cached audio is the source of truth.
- [low] Extending gaps for transitions inflates total duration. - GAP_EXTENDED diagnostics, fit report counts it, A can choose cuts.
- [low] AAC delay or container offsets break A/V sync. - S10; sync gate; video stream copy only.
- [low] say voices missing on a machine or changing across macOS versions. - Dev/CI only, structural tests, doctor lists voices.
- [low] Whisper hallucination on very short or silent clips. - Skip QA under 3 words, -nf/-sns options, pin language en.
- [low] Residual provenance risk in Kokoro training data (model card). - Credit Kokoro in README; engine is swappable behind the adapter.

## Interface requests to other areas

- [A Storyboard] Line = {id, speaker: castId, text (plain display text, no markup), pause_after_ms?: 0..3000, say?: [{word: int 0-based display-word index, as: string}]}. No separate spoken field. Every line belongs to exactly one shot. 3-35 words per line (cartoon exclamations excepted). pause_after_ms 0 means continuous.
- [A] Anchor union for beats and shot audio cues: {line, word: <exact word as written>, nth?: int>=1, edge?: 'start'|'end', offset_ms?: int} or {shot_ms: int}. `at` optional on beats. Anchors may reference only lines inside the same shot. I export splitDisplayWords and resolveWordAnchor so A's validator can check anchors.
- [A] Shot fields I read: id, enter ('cut' | {transition: catalogId}), lines, beats, audio[], optional hold_ms for line-less shots, plus the untouched body (stage, actors, props, text, camera) which I pass through as ResolvedShot.body. Scene: id, bg, template?.
- [A] Meta I read: target_seconds (clamped 60-180, default 90), music {ref, duck: boolean}, cast [{id, char?, voice}] (narrator has no char). The orchestration consumes FitReport (status, deltaWords, order) for the trim/expand re-prompt loop (max 2 iterations) and may call estimateSeconds before TTS.
- [C Catalog] Character manifest `voice: VoiceSpec` (type from @ideareel/timeline) including a `say` dev voice, and `shapes: 'AF'|'AH'` (G/H optional; the compiler maps G->B, H->C). Add optional pronunciations.yaml defaults.
- [C] Transition manifest: frames (durationInFrames) and optional sfx id. Template/shot timing function timing(shot) -> {leadIn (entrance frames), min, tail, beatTail}. The compiler takes max with its defaults.
- [C] Music/SFX manifest entries: kind, file, mood[], energy 1-5, loopable ('seamless'|'xfade'), license (SPDX), attribution, optional gainDb and, for SFX, an onsetMs override. The catalog loader merges my audio-index sidecar (sha256-keyed measured facts) and fails the build on non-allow-listed licenses. Mood vocabulary and credits.txt writer are C's; I expose used asset ids from the timeline.
- [C Interpreter] Consume timeline.json as follows. shots[].from/frames map to TransitionSeries sequences with transition frames = transitionIn.frames, so total = last shot end. visemes[cast] is keyframes (shape holds until next key). Draw captions from captions.cues[format] and captions.words for karaoke. Beat dispatch is by `at`; `do` is the passthrough payload. The final render must be muted (renderMedia muted). Studio plays one <Audio src=audio.previewMix>; copy the preview file into the bundle's public dir.
- [C] Caption profile defaults (16:9 2x42, 9:16 3x26) live in CompilerConfig. If the drawn style needs other limits, C overrides the config rather than re-segmenting.
- [CLI owner] Register the verbs listed under filesAndPackages and the run-directory layout for stems/master/preview; cache location `.ideareel/cache`, user home `~/.ideareel`.

## Open questions for the owner

- At M2, do you approve the first-run downloads? They are the Python venv with torch (likely 1-2 GB, unverified), Kokoro weights (~327 MB) plus voices (~28 MB), the spaCy en_core_web_sm model, and optionally `brew install whisper-cpp` with ggml base.en (148 MB) and small.en (488 MB).
- Should Kokoro run on CPU (more repeatable) or MPS (faster, maybe not bit-identical)? Decided after spike S2.
- Are CC-BY music tracks acceptable (credit text goes in the video description), or CC0 and your own procedural assets only?
- Are burned-in captions on by default for both formats, or opt-in with --captions?
- After the voice samples (S8), which cast voices do you prefer, and is the pitch-shifted cartoon sound acceptable?

