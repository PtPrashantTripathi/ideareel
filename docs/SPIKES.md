# Spikes

Every spike has a script under `spikes/`, explicit pass/fail numbers, a fallback and a dated result here.
Status: `not run` / `pass` / `fail (fallback adopted)`. A failed spike changes `DECISIONS.md` before dependent code is written.

| Id | Question | Pass criteria | Fallback if it fails | Status |
|---|---|---|---|---|
| SP1 | Does Remotion 4.0.547 run on Node 26.12 with pnpm workspaces, fontsource fonts, Studio and local port binding? | Two MP4s (1920x1080 and 1080x1920, 60 frames, h264), the imported font demonstrably used, Studio answers on localhost, no engine or native-module errors | Node 24 LTS via a version manager (needs approval); Chrome Headless Shell vs installed Chrome decided here | not run |
| SP2 | Render throughput on a synthetic SVG-heavy composition (2 puppet-like groups of ~100 nodes, 200-node background, captions), concurrency 2/4/6/8, jpeg 95/80 vs png | Extrapolated 5400-frame final <= 12 min and draft <= 5 min at best concurrency | Bake layers to PNG, cut node counts, simpler backgrounds | not run |
| SP3 | ffmpeg stem mix + two-pass loudnorm + mux sync on synthetic audio (no network) | 3-minute synthetic mix integrated -14 +/- 0.5 LU, true peak <= -1.5 dBTP, loudnorm `normalization_type` linear, abs(video - audio duration) <= 1 frame after mux | Plain gain + `alimiter` instead of linear loudnorm | **pass** (2026-11-30) |
| SP4 | Structured outputs on a full-size synthetic catalog schema (needs API key, <= $3) | No 400; 20/20 outputs parse; >= 95% pass catalog-ref validation; calls 2+ read >= 90% of the static prefix from cache; `fallbacks:"default"` accepted together with `output_config.format` and streaming | SDK refusal-fallback middleware; schema demotions (per-kind enums, post-parse id validation) | not run |
| SP5 | Kokoro install, real-time factor and timing (needs download approval, ~1-2 GB + 327 MB) | RTF <= 0.5 on cpu or mps; median first-phone onset within 60 ms of waveform energy onset; `len(dur) = len(ps)+2` on >= 99% of lines | Proportional timing + energy-driven visemes | not run |

## Results

Newest first. Script: `pnpm spike:mix` (`spikes/sp3-mix/run.ts`); raw numbers land in `.ideareel/spikes/mix/result.json` (gitignored).

### 2026-11-30 - SP3 ffmpeg mix + loudnorm + mux: PASS

Setup: 180 s synthetic programme (5400 frames = 8,640,000 samples per channel, 1600 samples per frame): 28 speech-like narration
lines (levels around -20 dBFS, +/-3 dB), a stereo music pad at -28 dBFS stem level ducked -8 dB under speech by a Node-computed
envelope (70 breakpoints: 5-frame pre-roll, 12-frame release, gaps < 24 frames merged), SFX pops peaking -12 dBFS. Stems are raw
f32le built in Node (2.2 s); ffmpeg 9.0.2 graph from `docs/design/02-audio-timeline.md` section 5; total spike runtime 17 s.

| Check | Result |
|---|---|
| Final MP4 integrated loudness | -14.0 LUFS (target -14 +/- 0.5) |
| Final MP4 true peak | -1.7 dBTP (SP3 criterion <= -1.5; QA gate <= -1.0) |
| loudnorm pass 2 `normalization_type` | `linear` |
| abs(video - audio duration) | 0.00 frames; video has exactly 5400 frames |
| loudnorm output sample rate | 192 kHz (confirmed; always follow with `aresample=48000`) |
| `amultiply` fallback | works (sine x 0.5 envelope = -6 dB) |

Findings that change the design (recorded in `DECISIONS.md`):

1. **Linear loudnorm needs an adaptive pre-limiter.** With a fixed pre-limiter ceiling (-6 dBFS) the measured peak-to-loudness ratio was
   15.7 dB, so reaching -14 LUFS would exceed the true-peak target; ffmpeg then silently fell back to `dynamic` mode. Fix: after pass 1
   compute `ceiling_dBFS = TP_target - (-14 - I_measured) - 0.4`, clamp `alimiter limit` to [0.0625, 0.5], re-measure, then run pass 2.
2. **AAC adds about 0.5 dB of true peak** (master WAV -1.8 -> final MP4 -1.3). Master target is now -2.1 dBTP so the final lands near -1.7.
3. Synthetic speech here is a stand-in: real Kokoro audio changes PLR and LRA, so the adaptive step and the plain-gain fallback both
   stay in the real implementation (M1) and are re-checked in M3 with real voice.
