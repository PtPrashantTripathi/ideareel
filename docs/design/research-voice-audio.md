# Research: free local voice and audio stack

> Exported from the 2026-11-30 research pass.

## Recommended defaults

- **TTS default:** Kokoro-82M (Apache-2.0 code and weights) through Python `kokoro` 0.9.4 in a project-local venv built from /opt/homebrew/bin/python3.12, driven by a small tts_worker.py called by the Node CLI over JSON/stdio. Synthesize per sentence/line, 24 kHz mono, write WAV plus a JSON sidecar of {tokens: text, phonemes, start_ts, end_ts}. Cast: af_heart, af_bella, am_michael, am_puck, bm_george, bf_emma, plus blended voices ('af_heart,af_bella') and per-character speed (0.9-1.1) and ffmpeg pitch shifts for variety.
- **TTS fallback:** Kitten TTS 2 Mini (Apache-2.0 code and weights, `pip install kittenml`, ONNX CPU, 11 English personas including elderly grandmother and character voices) as a second cast pack, timed with whisper.cpp. If Python must be dropped entirely: sherpa-onnx-node + Kokoro ONNX model. Later upgrade for expressive child/elder/creature voices: Qwen3-TTS (Apache-2.0) via mlx-audio.
- **Zero-install dev:** macOS `say` (Samantha, Daniel, Junior, Grandma, Grandpa, etc.) writing AIFF to WAV with ffmpeg. Word times estimated proportionally to syllable count. Use for unit tests and CI only, not for videos you publish.
- **Alignment:** Primary: Kokoro native token timestamps (no extra tool). Universal fallback and pronunciation QA: whisper.cpp 1.9.5 from `brew install whisper-cpp` with ggml-small.en (aligning) or base.en (QA), word-split JSON output, mapped back to script words by a diff. Defer MFA, WhisperX and Qwen3-ForcedAligner until a spike shows whisper.cpp is too loose.
- **Lip-sync:** Phoneme-driven Rhubarb-style viseme track (A-H plus X): Kokoro phonemes with token times when available, otherwise whisper.cpp word times + CMUdict. Smooth at 30 fps (min hold 2 frames, keep A/G closures, lead audio by 1-2 frames, C/E in-betweens, rest X after >=150 ms gaps). Rhubarb 1.14.0 (MIT) as an optional backend once an arm64/Rosetta run is verified.
- **Music/SFX:** Commit only CC0 and your own procedural assets. Starter set: ~12 music beds (about 6 moods x 2, loopable, 60-180 s; CC0 from OpenGameArt/FMA-CC0/Kenney jingles) + ~40 SFX (~20 procedural + ~20 Kenney CC0) + 2-3 stingers. CC-BY (incompetech) tracks are fetched by a script, never committed, and auto-credited. Pixabay/NC/SA content is allowed only in a gitignored user folder. 'Bring your own music': ~/.ideareel/music or ./user-assets/music/ (gitignored), indexed by ffprobe + loudness measurement into a cached index; the LLM picks by mood tag from the catalog, never by filename. Track licenses in assets/manifest.yaml (id, title, author, source_url, SPDX license, attribution_text, sha256, retrieved_at, redistributable). The build fails on non-allow-listed licenses and writes credits.txt beside each MP4 listing only the assets actually used.
- **Mix:** Work at 48 kHz float stereo (48000/30 = 1600 samples per frame, so cues land on exact samples). Resample TTS 24k->48k. Narration: highpass 70 Hz, acompressor (threshold=0.1, ratio 2.5, attack 10, release 150), per-line RMS match, then stem at about -18 LUFS. Music bed about -28 LUFS stem, ducked a further 8 dB under speech by an envelope computed in Node from the line timeline (150 ms pre-roll, 400 ms release, merge gaps <0.8 s), applied with ffmpeg `amultiply`. SFX peaks about -12 dBFS. Sum with `amix=inputs=3:normalize=0`. Master with two-pass loudnorm: `loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json` -> pass 2 with measured_* and linear=true, then `aresample=48000`, `alimiter` as a safety. Encode `-c:a aac -b:a 192k -ar 48000 -ac 2 -movflags +faststart`.

### First-run downloads

- Python venv packages (pip): kokoro>=0.9.4, soundfile (pulls torch, transformers, misaki[en] with spaCy, num2words, espeakng-loader). Size likely 1-2 GB (unverified). Needs approval.
- spaCy English model (misaki auto-downloads on first G2P use, about 10-50 MB, unverified).
- Hugging Face hexgrad/Kokoro-82M: kokoro-v1_0.pth 327 MB, config.json, voices (54 files, 28 MB total, fetched lazily) into ~/.cache/huggingface.
- `brew install whisper-cpp` (1.9.5 bottle) plus ggml-base.en.bin (148 MB) and ggml-small.en.bin (488 MB) from huggingface.co/ggerganov/whisper.cpp.
- Optional fallback: kittenml pip package and KittenML/kitten-tts-2-mini int8 (83 MB).
- Optional: Rhubarb-Lip-Sync-1.14.0-macOS.zip (87 MB) from the GitHub release.
- Optional: Kenney audio pack ZIPs (CC0) and the curated CC0 music tracks, via a fetch script with a pinned manifest.
- Node packages (npm): none are required for audio beyond a tiny SRT/VTT writer (e.g. `subtitle` 4.2.2 MIT, optional).

## Mixing recipe

Targets: -14 LUFS integrated, true peak at or below -1.0 to -1.5 dBTP, LRA about 11. YouTube normalizes playback to about -14 LUFS and, per secondary sources, only turns louder files down and does not boost quieter ones. I did not find an official Google page, and Shorts behavior is disputed. Shorts/TikTok vertical uses the same target. Loudnorm: single-pass runs in dynamic mode and can pump on speech, so use the two-pass linear mode (measure, then pass measured_I/LRA/TP/thresh/offset with linear=true), and resample back to 48 kHz after it. Ducking: prefer a computed envelope over ffmpeg `sidechaincompress` (available: threshold, ratio, attack, release, level_sc, makeup, mix) because the narration timeline is known in advance, so the music can dip BEFORE a line starts, with no pumping, deterministic and cacheable. The same envelope can drive on-screen music-reactive effects. Keep sidechaincompress only as a quick preview. Padding: 0.3 s music-only lead-in, 0.4-0.7 s between scene lines (per-line pause_after_ms), 1.0-1.5 s tail with a music fade, and make the audio the master clock for scene length. AAC: ffmpeg's native `aac` (and `aac_at` exist; libfdk is absent) at 192 kbps, 48 kHz, stereo.

## Captions

Generate SRT and VTT in Node from the aligned word list, with no external tool. Segment at sentence ends and pauses of at least 300 ms, with 1.0-6.0 s per cue. For 16:9 use at most 2 lines of 42 characters each; for 9:16 use at most 3 lines of 24-28 characters. Put 16:9 captions in the lower third (about 6-8% bottom margin). Put 9:16 captions around 60-70% of the height, clear of the typical platform overlay zone at the bottom (zone sizes unverified). Style: bold sans-serif, white text with a dark outline (4-6 px at 1080p) or a semi-opaque box, font size about 4.5% of the frame height (16:9) and about 5% of the frame width (9:16). Karaoke-style word highlighting can use the word times. IMPORTANT: this machine's ffmpeg has NO libass/freetype, so the `subtitles` and `drawtext` filters do not exist (verified via `ffmpeg -filters`). Burn captions in with the renderer itself. Also mux soft subtitles with `-c:s mov_text` (the encoder exists) and ship the .srt/.vtt files next to the MP4.

## Pipeline hygiene

- Chunking: the script JSON is split into utterances (one sentence or one dialogue line, 8-30 words). Never send a whole paragraph. Merge fragments under 3 words into the neighbor, cap at ~35 words, and split long sentences at commas. Kokoro's own limit is 510 phonemes and it warns when exceeded.
- Pauses/breaths: Kokoro has no pause markup. Insert digital silence yourself: ~0.25 s after a sentence, 0.5-0.8 s after a paragraph or beat, up to 1.2 s for a dramatic pause, via a `pause_after_ms` field in the script schema. Add 5-20 ms fades at line joins to avoid clicks. Breath sounds are optional (CC0 breaths from Freesound).
- Text normalization before synthesis: have Claude emit both `text` (for captions) and `spoken` (for TTS). Spell out numbers, dates, units, currencies and symbols, and write acronyms as letters (GPU->'G P U') or words ('SQL'->'sequel') as intended. A deterministic fallback should use num2words (misaki already depends on it). Keep a project lexicon `pronunciations.yaml` {word -> respelling or IPA}, applied as '[word](/IPA/)' for Kokoro.
- Mispronunciation QA loop: after synthesis, transcribe each line with whisper.cpp base.en, normalize both texts, compute a word-level diff, and flag lines with WER above ~15% or missing/extra words. Auto-retry with a respelling or IPA override (propose IPA from the espeak-ng phonemizer, which is bundled via espeakng-loader). After 2 failed retries, surface the line in the review/preview report for a human fix.
- Caching: key = sha256 of canonical JSON {engine, engine_version, model revision/hash, voice or blend spec, speed, lang, spoken_text, pronunciation overrides, sample rate, post-processing params}. Store cache/tts/<hash>.wav + <hash>.json (tokens, phonemes, durations). Derived stages (alignment, visemes, resample, loudness) are keyed by input hash + their params, writes are atomic (temp + rename), and the cache is gitignored. Editing one line re-synthesizes only that line.
- Determinism: pin kokoro/misaki/torch versions in a lockfile and record them in the cache key. Voice-blend specs and speeds go in the character catalog, not in the LLM output; the LLM can only reference character ids.
- Level consistency: match RMS per line and per character before assembly (loudnorm is unreliable on very short clips). Measure the final mix with ebur128 and fail the render if it is off by more than 1 LU or the true peak exceeds -1 dBTP.
- Preview: provide `ideareel preview` that mixes with sidechaincompress or the cheap envelope at low quality, so the review step costs seconds, and only the final render does the two-pass loudnorm.

## Gotchas

- Python: system python3 is 3.9.6, too old for kokoro (needs 3.10-3.12 on PyPI 0.9.4) and mlx-audio (>=3.11). /opt/homebrew/bin/python3.12 (3.12.15) exists, so `python3.12 -m venv` works and no uv/conda is required. uv is not installed.
- ffmpeg 9.0.2 here has no libass, freetype, or drawtext (verified `-filters`), so ffmpeg cannot burn captions. The renderer must draw them. Soft subs via mov_text are fine.
- kokoro-js (Node) returns audio only, with no timestamps. The native timestamp feature exists only in the Python KPipeline, and only for English (lang_code a/b). Choosing Python for the TTS worker is a project-level decision driven by this.
- Remotion's installWhisperCpp() compiles whisper.cpp from source and needs cmake. cmake is not installed here. Use the Homebrew bottle (whisper-cpp 1.9.5) and call whisper-cli directly.
- Rhubarb has no Homebrew formula and its macOS zip architecture is unverified (an open issue references M1/arm). Plan for the text/phoneme-driven path as the default.
- Piper's engine is GPL-3.0-or-later and the voices carry per-dataset licenses; several popular voices (en_US ryan, hfc_male) are CC BY-NC-SA, and northern_english_male is CC-BY-SA. Allow-list voices explicitly.
- F5-TTS weights are CC-BY-NC and XTTS-v2 is CPML non-commercial: both excluded. MusicGen weights are CC-BY-NC: excluded.
- Pixabay content cannot be redistributed as standalone files, so it cannot go in a public repo. Pixabay and OpenGameArt pages returned HTTP 403 to my scripted fetches, so download scripts for them may fail and need manual steps.
- Kokoro's male voices are the weakest (best graded C+), and there are no child or elder voices. If the cartoon cast needs those, plan on Kitten 2 personas or Qwen3-TTS VoiceDesign.
- Kokoro is stale relative to the field (HF last modified 2025-04-10; kokoro-js npm last modified 2025-05-03), though it is still the only verified-timestamp option. Re-run a bake-off against Kitten 2, Qwen3-TTS and Pocket TTS during the first spike.
- Chatterbox: Resemble archived the repo and every output has a PerTh watermark; cloning needs a reference clip whose license you must own or verify.
- The 'say' voices are Apple-licensed. Use them for dev/CI only.
- Loudness claims about YouTube come from secondary sources, not Google's own docs.

## Text-to-speech candidates

### Kokoro-82M via Python `kokoro` 0.9.4 + `misaki` G2P (RECOMMENDED DEFAULT)
- **codeLicense:** Apache-2.0 (kokoro and misaki 0.9.4, PyPI 2025-04-05)
- **weightsLicense:** Apache-2.0 (HF hexgrad/Kokoro-82M). The model card says it was trained on permissive/public-domain audio plus synthetic audio from major providers, which is a small residual provenance risk.
- **outputUseTerms:** Apache-2.0 weights, so generated audio is free to use and share. Attribution is not required (still credit Kokoro in the repo README).
- **quality:** Best naturalness per MB for narration. VOICES.md grades af_heart A, af_bella A-, af_nicole B-, bf_emma B-. Male voices are weaker (am_michael/fenrir/puck C+, bm_george/fable C). VOICES.md warns of weakness on very short utterances and rushing on long ones, so synthesize sentence by sentence.
- **speedAppleSilicon:** No first-party number. Third-party/vendor claims: well under real time (RTF ~0.03-0.16 across MLX, ONNX and CoreML builds on M1-M5). Benchmark on this machine in `ideareel doctor`.
- **install:** Use the existing /opt/homebrew/bin/python3.12 (3.12.15 verified): `python3.12 -m venv .venv && .venv/bin/pip install 'kokoro>=0.9.4' soundfile`. Python 3.10-3.12 is required; system 3.9.6 is too old. misaki[en] pulls espeakng-loader (bundled espeak-ng, no brew needed), spaCy, num2words and torch. Optional on M-series: PYTORCH_ENABLE_MPS_FALLBACK=1 (README).
- **modelSizeAndCache:** kokoro-v1_0.pth 327 MB, voices 54 files / 28.3 MB (loaded lazily), in ~/.cache/huggingface/hub. torch/transformers/spaCy wheels add on the order of GB (unverified).
- **voices:** 54 voices across 8 languages. English: 20 American (11F/9M) plus 8 British (4F/4M). No child or elder voices, so use blending, speed, and ffmpeg asetrate+atempo pitch shifts for cartoon variety.
- **languages:** EN-US, EN-GB, ES, FR, HI, IT, JA, PT-BR, ZH (misaki extras per language).
- **controls:** speed float or callable, split_pattern regex. Voice blending: comma-delimited voices like 'af_heart,af_bella' average the voice tensors, which gives extra distinct cast voices. Inline pronunciation: '[Kokoro](/kˈOkəɹO/)' (misaki README). No emotion tags.
- **timestamps:** YES, English only (lang_code 'a'/'b'). KPipeline.join_timestamps sets start_ts/end_ts on every token from the model's own pred_dur, and each Result carries tokens, phonemes (misaki IPA-like) and audio. These are native durations of the generated audio, so no ASR is needed. Non-English voices get no timestamps.
- **longForm:** Pipeline auto-splits at newlines and at a 510-phoneme limit (pipeline.py). Prosody does not carry across calls, so synthesize per sentence/line, keep 8-30 words, merge fragments under 3 words, and insert silence yourself.
- **verdict:** DEFAULT. It is the only engine verified here that returns native word-level timestamps and phonemes for English, it has the most mature G2P/inline-IPA control, and it is permissively licensed. The Node-only kokoro-js lacks timestamps, so drive this from a small Python worker.
- **Sources:** https://github.com/hexgrad/kokoro, https://raw.githubusercontent.com/hexgrad/kokoro/main/kokoro/pipeline.py, https://raw.githubusercontent.com/hexgrad/kokoro/main/pyproject.toml, https://huggingface.co/hexgrad/Kokoro-82M, https://huggingface.co/hexgrad/Kokoro-82M/blob/main/VOICES.md, https://pypi.org/project/kokoro/, https://github.com/hexgrad/misaki, https://raw.githubusercontent.com/hexgrad/misaki/main/EN_PHONES.md

### kokoro-js (npm 1.2.1)
- **codeLicense:** Apache-2.0
- **weightsLicense:** Apache-2.0 (onnx-community/Kokoro-82M-v1.0-ONNX)
- **outputUseTerms:** Same as Kokoro.
- **quality:** Same model, ONNX-quantized. Phonemizes with the espeak WASM 'phonemizer' package, not misaki, so it is a little less accurate on English edge cases.
- **speedAppleSilicon:** unverified (CPU ONNX; no CoreML provider in the Node path shown).
- **install:** `npm i kokoro-js`; in Node use device 'cpu'. dtype options fp32/fp16/q8/q4/q4f16.
- **modelSizeAndCache:** ONNX variants: model.onnx 326 MB, fp16 163 MB, q8f16 86 MB, quantized 92 MB (HF tree). Downloaded by transformers.js.
- **voices:** ~28 English voices (README: 32+ listed).
- **languages:** English voices only in the JS port.
- **controls:** voice, speed, stream() with a text splitter. No lexicon or IPA parameter is documented.
- **timestamps:** NO. generate() returns only a RawAudio waveform (source inspected) and exposes no durations or tokens.
- **longForm:** stream() splits sentences.
- **verdict:** Use only if the project must stay pure Node and you accept proportional or Whisper-derived timing. Last npm modification 2025-05-03, so it is not actively developed.
- **Sources:** https://www.npmjs.com/package/kokoro-js, https://raw.githubusercontent.com/hexgrad/kokoro/main/kokoro.js/src/kokoro.js, https://github.com/hexgrad/kokoro/blob/main/kokoro.js/README.md, https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX

### kokoro-onnx (PyPI 0.6.1, 2026-08-19)
- **codeLicense:** MIT
- **weightsLicense:** Apache-2.0 (Kokoro)
- **quality:** Same Kokoro model via ONNX Runtime.
- **speedAppleSilicon:** README claims 'near real-time on macOS M1'. A third-party review measured RTF ~0.16 on an M3 Pro (CPU).
- **install:** `pip install -U kokoro-onnx` (Python 3.10-3.13). Needs kokoro-v1.0.onnx plus voices-v1.0.bin; the README recommends misaki for G2P.
- **modelSizeAndCache:** README: ~300 MB full, ~80 MB quantized.
- **timestamps:** Not documented in the README. The audio comes from session output index 0 (unverified whether durations are exposed).
- **verdict:** Lighter-dependency alternative to torch. Choose it only if torch is a problem. It loses the verified token timestamps.
- **Sources:** https://github.com/thewh1teagle/kokoro-onnx, https://pypi.org/project/kokoro-onnx/

### mlx-audio (PyPI 0.6.8, 2026-11-23)
- **codeLicense:** MIT
- **weightsLicense:** Per model. Kokoro, Kitten 2 (mini/nano/pico) and Qwen3-TTS are Apache-2.0; Chatterbox is MIT. Verify each model repo before use.
- **quality:** Apple-native MLX runner for 25+ TTS models (Kokoro, KittenTTS, Qwen3-TTS, Chatterbox, Dia, CSM, Orpheus-class, Voxtral, ...). Quality is that of the model chosen.
- **speedAppleSilicon:** Vendor/third-party: MLX Kokoro ~2x slower than a CoreML build (still ~0.03 RTF on an M1 Mini-class machine). An issue noted a broadcast-shape error on 3 s clips in an older pin. Unverified for current release.
- **install:** `pip install -U mlx-audio` (Python >=3.11, so use the 3.12 venv). CLI `mlx_audio.tts.generate --model mlx-community/Kokoro-82M-bf16 --text ...`. Also an OpenAI-compatible REST server.
- **modelSizeAndCache:** Per model, HF cache. mlx-community/Kokoro-82M-bf16 is ~390 MB.
- **timestamps:** TTS: Kokoro Output carries pred_dur (inspected in kokoro.py), but no per-word join was found. STT side has Qwen3-ForcedAligner (word-level) and Whisper.
- **verdict:** Best route to add expressive or character voices later (Qwen3-TTS VoiceDesign, Kitten 2) on the Mac GPU. Not needed for v1 default narration.
- **Sources:** https://github.com/Blaizzy/mlx-audio, https://pypi.org/project/mlx-audio/, https://raw.githubusercontent.com/Blaizzy/mlx-audio/main/mlx_audio/tts/models/kokoro/kokoro.py, https://github.com/mattmireles/kokoro-coreml

### sherpa-onnx (npm sherpa-onnx-node 2.0.3 / PyPI sherpa-onnx 2.0.3, 2026-11-22)
- **codeLicense:** Apache-2.0
- **weightsLicense:** Per model: Kokoro Apache-2.0; Piper-VITS voices vary per voice; Matcha/Kitten/Pocket/Supertonic have their own terms.
- **quality:** A runtime for many models: Kokoro (multi-lang v1_1 with 103 speakers, en v0_19, 53-103 speakers), Piper/VITS, Matcha, KittenTTS, PocketTTS, Supertonic, ZipVoice.
- **speedAppleSilicon:** Third-party (vendor) benchmark: CPU 4-thread ~0.5 s for 4 words, ~2.1 s for 36 words on an M4 Max (RTF roughly 0.2-0.3, vendor-reported).
- **install:** `npm i sherpa-onnx-node`; the optional deps include prebuilt sherpa-onnx-darwin-arm64 (verified in the registry). Models are separate downloads (GitHub releases tts-models/*.tar.bz2).
- **modelSizeAndCache:** Download tarballs by hand into a project models dir.
- **controls:** sid, speed, silenceScale (Node example).
- **timestamps:** Node Kokoro example returns only samples and sampleRate. No word timestamps are shown (unverified for the whole API).
- **verdict:** The credible pure-Node option (sync/async JS API) if Python is rejected. Pair with Whisper alignment. Rank below Kokoro-Python for timing quality.
- **Sources:** https://k2-fsa.github.io/sherpa/onnx/tts/index.html, https://github.com/k2-fsa/sherpa-onnx, https://www.npmjs.com/package/sherpa-onnx-node, https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/master/nodejs-addon-examples/test_tts_non_streaming_kokoro_en_lexicon.js, https://k2-fsa.github.io/sherpa/onnx/tts/pretrained_models/kokoro.html, https://runanywhere.ai/blog/metalrt-speech-fastest-stt-tts-apple-silicon

### Piper (piper-tts 1.8.0, OHF-Voice/piper1-gpl; old rhasspy/piper is archived)
- **codeLicense:** GPL-3.0-or-later (engine). The old rhasspy/piper repo (MIT) was archived 2025-08-26.
- **weightsLicense:** No project-level grant. Per-voice MODEL_CARD, and the card names the dataset license only. Verified examples: en_US libritts_r (904 speakers) CC BY 4.0; en_GB alba CC BY 4.0; en_US ryan CC BY-NC-SA 4.0 (avoid); en_US hfc_male CC BY-NC-SA (avoid); en_GB northern_english_male CC-BY-SA 4.0; en_US lessac under the Blizzard 2013 license (check before use).
- **outputUseTerms:** Output audio is not GPL. Keep the GPL engine in a separate subprocess/venv so the repo stays permissive.
- **quality:** Fast and intelligible but more robotic than Kokoro. Quality tiers x_low to high.
- **speedAppleSilicon:** unverified (known to be much faster than real time on CPU).
- **install:** `pip install piper-tts` (requires Python >=3.9, so even the system 3.9 works). Voices come from HF rhasspy/piper-voices (MIT repo wrapper, per-voice dataset licenses).
- **voices:** Many English voices; a multi-speaker libritts_r gives variety. Voice license check is mandatory per voice.
- **languages:** ~35 locales (ar, ca, cs, cy, da, de, el, en, es, fa, fi, fr, hu, ...).
- **controls:** length_scale (speed), noise params, espeak phonemes.
- **timestamps:** YES. Source shows AudioChunk.phoneme_id_samples and phoneme_alignments (PhonemeAlignment), enabled with include_alignments=True (needs onnx). It gives phoneme-level sample counts.
- **verdict:** Secondary engine for voice variety and phoneme-exact timing. Allow-list only CC0/CC-BY voices (libritts_r, alba). Never ryan/hfc_male.
- **Sources:** https://github.com/OHF-Voice/piper1-gpl, https://raw.githubusercontent.com/OHF-Voice/piper1-gpl/main/docs/LICENSING.md, https://raw.githubusercontent.com/OHF-Voice/piper1-gpl/main/src/piper/voice.py, https://pypi.org/project/piper-tts/, https://huggingface.co/rhasspy/piper-voices, https://huggingface.co/rhasspy/piper-voices/raw/main/en/en_US/ryan/high/MODEL_CARD, https://huggingface.co/rhasspy/piper-voices/raw/main/en/en_US/libritts_r/medium/MODEL_CARD, https://github.com/rhasspy/piper

### Kitten TTS 2 (PyPI/GitHub KittenML/KittenTTS; models Nov 2026)
- **codeLicense:** Apache-2.0
- **weightsLicense:** mini/nano/pico: apache-2.0 (HF metadata, 2026-11-18). The flagship 1.7B 'kitten-tts-2' uses 'stellon-labs-community-license', whose terms I did not read: unverified, so do not use it yet.
- **outputUseTerms:** Apache-2.0 weights for the small models.
- **quality:** unverified by ears. Expression tags ([emotion], <event>, (((emphasis)))) and 'text preprocessing of numbers, currencies, dates' are claimed in the README.
- **speedAppleSilicon:** README: 'several times realtime on Apple silicon' with MLX (unverified numbers).
- **install:** `pip install kittenml` (ONNX CPU by default) or `pip install 'kittenml[mlx]'` for Apple GPU. Code: KittenTTS('KittenML/kitten-tts-2-mini').generate(text, voice='Eleanor', speed=1.0).
- **modelSizeAndCache:** mini int8 ONNX 82.7 MB, int4 47.5 MB; nano 8.8-17 MB; pico 4 MB (model card).
- **voices:** mini: 82 M params, 16 languages, 118 voices total; English has 11 named personas (Eleanor somber historian, Edith elderly grandmother, Otis rumbling blues musician, Max energetic announcer, Danny cheerful host, Diana stern officer...). Elder/character personas are exactly what Kokoro lacks.
- **languages:** mini 16, flagship 20.
- **timestamps:** None documented.
- **longForm:** README claims sentence-aware chunking with seamless joins.
- **verdict:** FALLBACK / second cast pack. Use for elder and character personas with the Apache 'mini'. Add Whisper alignment for its timing.
- **Sources:** https://github.com/KittenML/KittenTTS, https://huggingface.co/KittenML/kitten-tts-2-mini, https://huggingface.co/KittenML/kitten-tts-2, https://huggingface.co/api/models/KittenML/kitten-tts-2-mini

### Qwen3-TTS (Alibaba, Jan 2026; 0.6B/1.7B)
- **codeLicense:** Apache-2.0
- **weightsLicense:** apache-2.0 (HF Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice; mlx-community ports also apache-2.0)
- **quality:** Highest-expressiveness permissive option found: natural-language 'instruct' for emotion, rate and timbre, VoiceDesign from a text description (e.g. 'gruff old pirate'), 9 premium preset timbres (CustomVoice), 3-second voice cloning (Base). Quality unverified by ears.
- **speedAppleSilicon:** unverified.
- **install:** Via mlx-audio: `mlx_audio.tts.generate --model mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-8bit --text ... --voice Vivian`, or the official qwen package (CUDA-oriented README).
- **modelSizeAndCache:** Multi-GB checkpoints (HF repos 2.9-4.5 GB storage, approximate).
- **languages:** 10: ZH, EN, JA, KO, DE, FR, RU, PT, ES, IT, plus dialect profiles.
- **timestamps:** None. Align with Whisper or Qwen3-ForcedAligner.
- **verdict:** Optional v1.1 upgrade for character cartoons: VoiceDesign solves child/elder/creature voices. Too heavy for the default path.
- **Sources:** https://github.com/QwenLM/Qwen3-TTS, https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice, https://github.com/Blaizzy/mlx-audio

### Chatterbox / Chatterbox-Turbo / Nano (Resemble AI)
- **codeLicense:** MIT (repo now an archive: 'no support, updates, or paid tier')
- **weightsLicense:** MIT (HF ResembleAI/chatterbox, chatterbox-turbo)
- **outputUseTerms:** MIT, but every output carries Resemble's PerTh imperceptible neural watermark (README).
- **quality:** Expressive and popular. Turbo (350M) adds [laugh]/[cough]/[chuckle] tags; Nano (110M) is CPU-oriented; multilingual V3 has 23+ languages. Zero-shot cloning needs a reference clip, so you must own or license that clip.
- **speedAppleSilicon:** unverified.
- **install:** `pip install chatterbox-tts` (Python >=3.10; tested on 3.11). Mac via mlx-audio ports (chatterbox-fp16, multilingual-v3).
- **controls:** exaggeration/cfg (original), paralinguistic tags (Turbo/Nano).
- **timestamps:** None.
- **verdict:** Skip for v1 (archived, cloning-oriented, watermark, no timings). Revisit only if you want laughs/coughs for cartoons.
- **Sources:** https://github.com/resemble-ai/chatterbox, https://huggingface.co/ResembleAI/chatterbox, https://pypi.org/project/chatterbox-tts/

### Pocket TTS (Kyutai, 100M, Jan 2026)
- **codeLicense:** MIT
- **weightsLicense:** CC-BY-4.0 (HF kyutai/pocket-tts), so attribution is required. Voice presets have individual licenses: voice-donations CC0, VCTK CC-BY 4.0, Expresso CC-BY-NC (avoid).
- **quality:** Small CPU model with voice cloning, 7 languages (en, fr, de, pt, it, es, nl). Quality unverified by ears.
- **speedAppleSilicon:** README: ~6x real time on a MacBook Air M4 CPU, 2 cores.
- **install:** `pip install pocket-tts` (check PyPI) or use sherpa-onnx's PocketTTS example. About 24 English preset voices.
- **timestamps:** None documented.
- **verdict:** Interesting small CC-BY alternative if Kokoro disappoints. Needs attribution and per-voice license vetting.
- **Sources:** https://github.com/kyutai-labs/pocket-tts, https://huggingface.co/kyutai/pocket-tts, https://huggingface.co/kyutai/tts-voices

### Orpheus TTS 3B (Canopy Labs)
- **codeLicense:** Apache-2.0
- **weightsLicense:** apache-2.0 per HF card, but the model is built on a Llama-3B backbone (whether Llama terms flow through is unverified)
- **quality:** Very expressive with emotive tags (<laugh>, <sigh>, <gasp>...) and 8 fixed English voices (tara, leah, jess, leo, dan, mia, zac, zoe). Latency ~200 ms streaming on GPU.
- **speedAppleSilicon:** unverified; a 3B LLM-TTS is likely slower than real time on CPU.
- **install:** vLLM/CUDA-oriented; a no-GPU llama.cpp path exists. Heavy on a Mac.
- **timestamps:** None.
- **verdict:** Skip for v1: too heavy, no timings, only 8 voices.
- **Sources:** https://github.com/canopyai/Orpheus-TTS, https://huggingface.co/canopylabs/orpheus-3b-0.1-ft

### Dia 1.6B / Dia2 (Nari Labs)
- **codeLicense:** Apache-2.0
- **weightsLicense:** apache-2.0 (Dia-1.6B, Dia2-2B)
- **quality:** Generates two-speaker dialogue from [S1]/[S2] scripts with nonverbal tags ((laughs), (sighs)...), English only. Speaker voices are not fixed between runs without audio conditioning, which is bad for cast continuity.
- **install:** Dia2 README uses device='cuda'; a Mac path is not documented (unverified). An MLX Dia-1.6B port exists in mlx-audio.
- **timestamps:** Dia2 GenerationResult includes word timestamps (Mimi ~12.5 Hz frames). Dia2 is limited to ~2 minutes per generation.
- **verdict:** Not for v1. It is dialogue-native, but CUDA-first, English-only, and has unstable voices.
- **Sources:** https://github.com/nari-labs/dia, https://github.com/nari-labs/dia2, https://huggingface.co/nari-labs/Dia-1.6B

### F5-TTS
- **codeLicense:** MIT
- **weightsLicense:** CC-BY-NC-4.0 (HF SWivid/F5-TTS; README: 'pre-trained models are licensed under CC-BY-NC due to the training data Emilia')
- **quality:** Good zero-shot cloning.
- **install:** `pip install f5-tts` (1.2.0, 2026-11-26).
- **timestamps:** None.
- **verdict:** AVOID: non-commercial weights conflict with the project's license policy.
- **Sources:** https://github.com/SWivid/F5-TTS, https://huggingface.co/SWivid/F5-TTS

### XTTS-v2 (Coqui; maintained fork coqui-tts 0.28.0)
- **codeLicense:** MPL-2.0 (idiap fork)
- **weightsLicense:** 'other', coqui-public-model-license (CPML, non-commercial)
- **quality:** Good cloning, but dated (2023).
- **install:** `pip install coqui-tts` (Python 3.10-3.14).
- **timestamps:** None.
- **verdict:** AVOID: non-commercial model license, and Coqui is defunct.
- **Sources:** https://huggingface.co/coqui/XTTS-v2, https://github.com/idiap/coqui-ai-TTS

### Parler-TTS mini v1
- **codeLicense:** Apache-2.0
- **weightsLicense:** apache-2.0
- **quality:** Controllable via text descriptions, but last release was Jan 2025 and the model is ~880M params and slow.
- **install:** `pip install parler-tts` (0.2.3).
- **timestamps:** None.
- **verdict:** Skip. Superseded by Qwen3-TTS VoiceDesign for description-driven voices.
- **Sources:** https://github.com/huggingface/parler-tts, https://huggingface.co/parler-tts/parler-tts-mini-v1

### macOS `say` / AVSpeechSynthesizer (zero-install dev/CI)
- **codeLicense:** n/a (OS built-in)
- **weightsLicense:** Apple system voices; redistribution terms for generated audio are unverified. Treat as dev/CI only, not for published videos.
- **quality:** Robotic/clearly synthetic, but stable and instant.
- **speedAppleSilicon:** Effectively instant.
- **install:** None. `say -v Samantha -o out.aiff --data-format=LEF32@24000 'text'`, then ffmpeg to WAV. Embedded commands such as [[slnc 400]] insert pauses.
- **voices:** Verified locally via `say -v '?'`: en_US Samantha, Fred, Ralph, Kathy, Junior, Eddy, Flo, Reed, Rocko, Sandy, Shelley, Grandma, Grandpa, plus Daniel and Moira, Karen, Rishi, Tessa, Tara and novelty voices (Bad News, Good News, Trinoids...). Junior/Grandma/Grandpa give child and elder placeholders for dev.
- **timestamps:** None from the CLI. Estimate word times proportionally to syllable/character count, or run Whisper.
- **verdict:** Zero-install dev/CI fallback and the engine for unit tests.
- **Sources:** local: `say -v '?'` on this machine (Darwin 25.6), https://ss64.com/mac/say.html

## Alignment options

### Native TTS durations (Kokoro token start_ts/end_ts; Piper phoneme_alignments)
- **License:** Apache-2.0 / GPL-3.0 engine
- **Summary:** If the TTS emits its own durations, the timing is exact for the generated audio, with no ASR or install. Kokoro gives per-token (word) times for English; Piper gives per-phoneme sample counts. Only the Python packages expose them.
- **Verdict:** PRIMARY for English Kokoro. Validate once against Whisper on a sample to calibrate any constant offset.
- **Sources:** https://raw.githubusercontent.com/hexgrad/kokoro/main/kokoro/pipeline.py, https://raw.githubusercontent.com/OHF-Voice/piper1-gpl/main/src/piper/voice.py

### whisper.cpp 1.9.5 (+ Remotion @remotion/install-whisper-cpp transcribe()/toCaptions())
- **License:** MIT (whisper.cpp, weights MIT per HF ggerganov/whisper.cpp); @remotion/install-whisper-cpp npm license MIT
- **Summary:** Universal fallback aligner for any audio (other TTS engines, say, user audio). Metal on Apple Silicon. Remotion's wrapper passes --dtw for token-level times and offers splitOnWord, and toCaptions() yields Caption objects (requires Whisper.cpp >=1.5.5). Input must be 16 kHz 16-bit WAV.
- **Install:** Preferred: `brew install whisper-cpp` (bottled 1.9.5, no cmake) then spawn `whisper-cli` yourself with JSON output and word splitting (e.g. -ojf, -ml 1 / --split-on-word, --dtw). Remotion's installWhisperCpp() instead compiles from source and needs cmake (NOT installed here; version >=1.7.3 needs cmake).
- **Verdict:** FALLBACK/universal aligner and QA tool. Use base.en for QA, small.en for alignment. Verify accuracy on 3 sample lines in the first spike.
- **Sources:** https://github.com/ggml-org/whisper.cpp, https://www.remotion.dev/docs/install-whisper-cpp/transcribe, https://www.remotion.dev/docs/install-whisper-cpp/install-whisper-cpp, https://www.remotion.dev/docs/install-whisper-cpp/to-captions, https://huggingface.co/ggerganov/whisper.cpp, local: `brew info whisper-cpp` -> stable 1.9.5 bottled; `which cmake` -> not found

### WhisperX 3.8.6
- **License:** BSD-2-Clause
- **Summary:** Whisper plus wav2vec2 forced alignment for word timestamps. Python >=3.10.
- **Install:** `pip install whisperx` (torch based).
- **Verdict:** Skip for v1. Reconsider if whisper.cpp timings prove too loose.
- **Sources:** https://github.com/m-bain/whisperX, https://pypi.org/project/whisperx/

### Montreal Forced Aligner 3.4.5
- **License:** MIT
- **Summary:** Gold-standard phoneme- and word-level forced alignment with pretrained English acoustic models.
- **Install:** conda-forge only: `conda create -n aligner -c conda-forge montreal-forced-aligner -y` (conda/Miniforge is not installed here). Model/dictionary licenses are per resource (unverified).
- **Verdict:** v2 option only, for sub-word phoneme timing on non-Kokoro engines.
- **Sources:** https://github.com/MontrealCorpusTools/Montreal-Forced-Aligner, https://montreal-forced-aligner.readthedocs.io/en/latest/installation.html

### Qwen3-ForcedAligner-0.6B (via mlx-audio)
- **License:** Apache-2.0 (HF Qwen/Qwen3-ForcedAligner-0.6B, 2026-01-30)
- **Summary:** Word-level audio alignment model (ZH, EN, JA, KO...). Listed in mlx-audio as mlx-community/Qwen3-ForcedAligner-0.6B-8bit.
- **Install:** `pip install -U mlx-audio` in the py3.12 venv.
- **Verdict:** Watch list. Evaluate in a spike versus whisper.cpp; adopt if it is more accurate and simpler.
- **Sources:** https://huggingface.co/Qwen/Qwen3-ForcedAligner-0.6B, https://github.com/Blaizzy/mlx-audio

### Gentle and aeneas
- **License:** aeneas AGPL-3.0 (last PyPI release 2017-03-16); Gentle license field not returned by GitHub API (unverified)
- **Summary:** Older Kaldi/DTW-based forced aligners.
- **Verdict:** Do not use.
- **Sources:** https://pypi.org/project/aeneas/, https://github.com/lowerquality/gentle

## Lip-sync options

### Phoneme-driven viseme track from TTS timestamps (RECOMMENDED DEFAULT)
- **License:** Own code. Data: misaki EN phoneme list (Apache-2.0), cmu-pronouncing-dictionary npm 3.0.0 (ISC, 2022)
- **Summary:** Convert word times to phoneme times, map each phoneme to Rhubarb-style shapes A-H plus X, then smooth at 30 fps. Source of phonemes: Kokoro tokens (misaki's 49-symbol inventory with token start_ts/end_ts) when Kokoro is the engine; otherwise Whisper word times plus CMUdict ARPAbet (OOV fallback: Kokoro/espeak phonemizer or letter rules). Inside a word, split the span in proportion to phoneme class weights (vowel > nasal/liquid > stop/fricative).
- **Verdict:** DEFAULT. Implement the smoothing rules: quantize to frames (30 fps), min hold 2 frames except A/G which may be 1 frame, but never drop them; merge repeated shapes; remove 1-frame blips; lead the audio by 1-2 frames (convention: mouth shapes should precede the sound, recommendation, not sourced); honor Rhubarb's rule that A/B to D passes through C and C/D to F passes through E (README); rest X for gaps >=150 ms (>=5 frames) and hold the previous closed shape for shorter gaps; optional per-frame RMS to scale mouth openness.
- **Sources:** https://raw.githubusercontent.com/hexgrad/misaki/main/EN_PHONES.md, https://raw.githubusercontent.com/DanielSWolf/rhubarb-lip-sync/master/README.adoc, https://www.npmjs.com/package/cmu-pronouncing-dictionary

### Rhubarb Lip Sync 1.14.0 (DanielSWolf/rhubarb-lip-sync)
- **License:** MIT (LICENSE.md: dependencies are MIT/BSD-like; output belongs to you)
- **Summary:** Audio-in, mouth-cue-out CLI using PocketSphinx (English) or a language-independent 'phonetic' recognizer. Shapes A-F basic, G, H, X extended; export TSV/XML/JSON/dat (dat can use Preston Blair names).
- **Install:** Download Rhubarb-Lip-Sync-1.14.0-macOS.zip (87 MB, released 2025-04-03) from the GitHub release. No Homebrew formula (`brew info rhubarb-lip-sync` -> no formula). The zip's CPU architecture is unverified; open issue #176 'Spine Export Gui on Mac (M1/arm)' suggests no native arm64 build, so it likely needs Rosetta. Alternative: unofficial npm `rhubarb-lip-sync-wasm` 0.1.8 (MIT, 2025-03, 42 MB, by danieloquelis), whose correctness is unverified.
- **Verdict:** Optional backend (`--lipsync rhubarb`) once the binary is verified to run. Not the default.
- **Sources:** https://github.com/DanielSWolf/rhubarb-lip-sync, https://raw.githubusercontent.com/DanielSWolf/rhubarb-lip-sync/master/README.adoc, https://raw.githubusercontent.com/DanielSWolf/rhubarb-lip-sync/master/LICENSE.md, https://github.com/DanielSWolf/rhubarb-lip-sync/releases/tag/v1.14.0, https://github.com/danieloquelis/rhubarb-lip-sync-wasm

### Viseme set standards: Preston Blair 9-shape vs Rhubarb A-H,X
- **License:** n/a (conventions)
- **Summary:** Hanna-Barbera-origin 6 basic shapes (A-F) have become the de-facto 2D standard; Rhubarb adds G (F/V), H (long L), X (idle) and documents a mapping to Preston Blair names for its dat export. Use the Rhubarb letter set as the catalog's canonical character mouth contract, because outputs from the default pipeline and from Rhubarb are then interchangeable.
- **Verdict:** Adopt A-H,X as the schema enum, with G/H optional per character (fallback G->B, H->C).
- **Sources:** https://raw.githubusercontent.com/DanielSWolf/rhubarb-lip-sync/master/README.adoc

### lipsync-2d (Lumonopolis/lipsync-2d)
- **License:** Apache-2.0 (GitHub metadata; pushed 2026-11-26)
- **Summary:** New ML 'real-time multilingual 2D lip-sync and viseme prediction' (6.55 MB ONNX/WebGPU/WASM) with a Rhubarb-compatible CLI. Found only through repo search; I did not inspect its quality, weights or training-data license.
- **Verdict:** Watch list only. Not for v1.
- **Sources:** https://github.com/Lumonopolis/lipsync-2d

## Music and SFX options

### Kenney audio packs (kenney.nl)
- **License:** CC0 (public domain). Support page: attribution not required; free for commercial projects; CC0 allows redistribution and public repos.
- **Summary:** Audio category packs: Interface Sounds, UI Audio, Impact Sounds, Digital Audio, Sci-fi Sounds, RPG Audio, Casino Audio, Music Jingles, Voiceover Pack. Good for UI blips, hits, whooshes-style SFX and short jingles; no long music beds.
- **Install:** Manual or scripted download of each pack ZIP from kenney.nl (the asset pages sit behind the site). Record the pack URL and sha256 in the manifest.
- **Verdict:** Backbone of the SFX starter set (about 20-30 files).
- **Sources:** https://kenney.nl/support, https://kenney.nl/assets/category:Audio

### Synthesized/procedural SFX (own code)
- **License:** Yours (no third-party rights)
- **Summary:** Generate whoosh, pop, click, ding, thud, sparkle, rise, swipe and typewriter with deterministic scripts (filtered noise, sine sweeps via ffmpeg aevalsrc or Node DSP). Seeded, so reproducible and zero license tracking.
- **Verdict:** Include ~15-20 procedural SFX in the starter set.
- **Sources:** local: `ffmpeg -filters` shows aevalsrc, afade, lowpass/highpass, aecho on this machine

### OpenGameArt (opengameart.org) CC0 filter
- **License:** Per asset: CC0, CC-BY 3.0/4.0, CC-BY-SA, GPL, OGA-BY. Use CC0 only for committed files.
- **Summary:** Largest source of CC0 game-style loops and tracks. I could not fetch the site (HTTP 403 to my scripted request), so details are from general knowledge.
- **Verdict:** Primary source for ~10 CC0 music beds, curated manually and pinned in the manifest. Unverified FAQ text.
- **Sources:** https://opengameart.org/

### Freesound (CC0 filter)
- **License:** Per sound: CC0, CC-BY, CC-BY-NC, Sampling+ (deprecated). Mixing CC0 and CC-BY requires attribution on the derivative.
- **Summary:** Huge SFX library. Use only CC0 (and CC-BY with credit). API access to original files needs OAuth, and large downloads are discouraged through the API.
- **Verdict:** Manual curation of ~10-20 CC0 SFX. Fetch-script only after user approves an account/API key.
- **Sources:** https://freesound.org/help/faq/

### Pixabay Music/Sound Effects
- **License:** Pixabay Content License (not CC0; attribution not required). Per search-result summaries of the license/FAQ, you may not distribute content standalone, so it cannot be committed to a public repo as loose files. I could not fetch the official page (403).
- **Summary:** Free to use inside a video, including commercial. But files shouldn't live in a shareable repo; Content ID claims on tracks are possible.
- **Verdict:** Allowed only for the user's private 'bring your own music' folder, never committed.
- **Sources:** https://pixabay.com/service/license-summary/, https://pixabay.com/service/faq/

### incompetech (Kevin MacLeod)
- **License:** CC BY 4.0. Required credit: 'Title Kevin MacLeod (incompetech.com) Licensed under Creative Commons: By Attribution 4.0 https://creativecommons.org/licenses/by/4.0/'
- **Summary:** Large catalog of mood-tagged tracks, widely used for YouTube. Attribution must be easy to find (video description counts).
- **Verdict:** Best supplement for moods CC0 lacks. Fetch via a script and credit automatically from the manifest. Do not commit the files unless you also ship the credit text.
- **Sources:** https://incompetech.com/music/royalty-free/faq.html

### Free Music Archive and Musopen
- **License:** FMA: per track (CC0 filter exists per secondary sources; CC-BY-NC also present). Musopen: per recording (Public Domain Mark or CC variants incl. BY-NC-SA); the composition being public domain does not make the recording public domain.
- **Summary:** FMA's CC0-only filter is a source of indie CC0 tracks; Musopen is mainly classical recordings. Both need per-item verification. Only secondary sources were consulted.
- **Verdict:** Optional manual additions. Allow-list only CC0/PD-verified items.
- **Sources:** https://freemusicarchive.org/, https://musopen.org/

### Local AI music generators
- **License:** ACE-Step 1.5: code MIT and HF ACE-Music/Ace-Step1.5 MIT (2026-02). YuE: Apache-2.0 code. MusicGen weights CC-BY-NC-4.0 (avoid). Stable Audio Open: 'stable-audio-community' license, not OSI (read before use).
- **Summary:** ACE-Step 1.5 supports 10 s to 10 min tracks, has an MLX/macOS path (start_gradio_ui_macos.sh), and low VRAM needs, so it could generate original beds per video. Training-data provenance is not stated in the README (unverified), and copyright in AI music is uncertain.
- **Verdict:** Defer to v2 as an optional plug-in. Exclude MusicGen (NC).
- **Sources:** https://github.com/ace-step/ACE-Step-1.5, https://huggingface.co/ACE-Music/Ace-Step1.5, https://huggingface.co/facebook/musicgen-small, https://huggingface.co/stabilityai/stable-audio-open-1.0, https://github.com/multimodal-art-projection/YuE

### @remotion/sfx (npm 4.0.547)
- **License:** Package MIT; each sound has its own license ('See the license on the page of each sound')
- **Summary:** URLs for ~30 meme-style effects (whoosh, ding, vineBoom, wilhelmScream...). Docs say all files can be used without attribution, but the license section defers to per-sound pages, which is contradictory.
- **Verdict:** Do not vendor or depend on these for a shareable repo.
- **Sources:** https://www.remotion.dev/docs/sfx

## Unverified

- Real-time factors on THIS machine for Kokoro (PyTorch/MPS, MLX, ONNX), Kitten 2, Qwen3-TTS and Pocket TTS. All speeds above are vendor or third-party claims; benchmark in `ideareel doctor`.
- Whisper.cpp word-timestamp accuracy on clean TTS versus Kokoro's native timestamps (offset calibration and error in ms).
- Whether Kokoro token times line up with the waveform without a constant offset after concatenating chunks (MAGIC_DIVISOR logic seen, not tested).
- Whether mlx-audio's Kokoro or the Kokoro ONNX session expose usable per-word times.
- Whether sherpa-onnx's Node API exposes any duration or timestamp output beyond samples and sampleRate.
- Whether the Rhubarb v1.14.0 macOS zip is x86_64-only (Rosetta) or universal; the accuracy of the unofficial rhubarb-lip-sync-wasm; the quality and weight license of lipsync-2d.
- Subjective voice quality of Kitten TTS 2, Qwen3-TTS and Pocket TTS (I read specs and licenses, not audio). The terms of the 'stellon-labs-community-license' on the flagship Kitten TTS 2.
- Orpheus's Llama-derived license implications and Dia2's Apple Silicon support.
- Misaki's API for custom lexicon injection (only the inline '[word](/IPA/)' syntax is verified).
- Exact sizes of the pip install (torch etc.) and the spaCy model download.
- YouTube's official loudness help page (only secondary sources were read), Shorts loudness handling, and platform caption safe-zone dimensions.
- Official Pixabay license text and OpenGameArt/FMA/Musopen terms (403 or secondary-source only); ACE-Step training-data provenance; the macOS `say` redistribution terms; and the ffmpeg docs on loudnorm's internal 192 kHz upsampling (I know it from experience but did not read it in this pass; local `-h filter=loudnorm` only confirmed the option list).

