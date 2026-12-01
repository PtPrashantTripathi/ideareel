# voice-worker

The local voice of ideareel: Kokoro-82M behind a small JSON-lines worker. The TypeScript client is
`packages/audio/src/tts/kokoro.ts` (+ `kokoro-worker.ts`); the design is `docs/design/02-audio-timeline.md` sections 1 to 3 and A.

| File | Purpose |
| --- | --- |
| `tts_worker.py` | One process, one model. Reads requests on stdin, writes responses on stdout (fd 1 is reserved for the protocol). `--selftest` prints one JSON line with the real-time factor. |
| `prefetch.py` | The only networked step: downloads weights + voices into `~/.ideareel/hf` and writes `~/.ideareel/voice.lock.json`. |
| `requirements.txt` | Top-level pins (`kokoro==0.9.4`, `misaki[en]==0.9.4`, `soundfile`); torch is left to pip. |

Setup is `ideareel setup voice` (asks first, shows sizes). By hand:

```bash
/opt/homebrew/bin/python3.12 -m venv ~/.ideareel/venv
~/.ideareel/venv/bin/python -m pip install -U pip
~/.ideareel/venv/bin/pip install -r python/voice-worker/requirements.txt
~/.ideareel/venv/bin/python -m spacy download en_core_web_sm   # misaki would otherwise download it on first use
~/.ideareel/venv/bin/python python/voice-worker/prefetch.py
~/.ideareel/venv/bin/python python/voice-worker/tts_worker.py --selftest
```

Options: `--home DIR` (default `~/.ideareel`), `--device cpu|mps|auto` (default `cpu`; env `IDEAREEL_DEVICE`). The worker runs with
`HF_HUB_OFFLINE=1` unless the environment says otherwise. The wire format is documented in the header of `tts_worker.py`.
