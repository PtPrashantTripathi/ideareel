#!/usr/bin/env python3
"""ideareel Kokoro-82M TTS worker: JSON lines on stdin/stdout, one engine per process.

Protocol 1 (docs/design/02-audio-timeline.md section 2; the client is packages/audio/src/tts/kokoro-worker.ts):

  startup  -> {"event":"ready","protocol":1,"device":"cpu","versions":{...}}
              or {"event":"fatal","error":"..."} and exit 1 when the model cannot be loaded
  request  <- {"id","text","voice":"af_heart","speed":1.0,"lang":"a"|"b","seed":int,"out":"/abs/line.wav"}
  success  -> {"id","ok":true,"sr":24000,"samples":N,"phonemes":"...","pred_dur":[...],"tokens":[...],
               "graphemes":"...","chunks":[{"start","samples","n_ps","n_dur"}],"rtf":x}
  failure  -> {"id","ok":false,"error":"..."}

Only raw facts leave this process (phonemes, pred_dur, token times, the WAV); everything derived (word times, trimming, pitch)
is computed in TypeScript so it can be tested from recorded JSON. Requests are served strictly in order; the client pipelines them.

Never print to the protocol stream by accident: Kokoro and its dependencies write warnings to stdout, so fd 1 is pointed at stderr
and the protocol uses a private duplicate of the original stdout.
"""
from __future__ import annotations

import argparse
import json
import os
import platform
import sys
import time
import traceback

PROTOCOL = 1
SAMPLE_RATE = 24000  # Kokoro's native rate; the TypeScript side resamples to 48 kHz
REPO_ID = "hexgrad/Kokoro-82M"  # passing it explicitly stops KPipeline warning (on stdout) that it is guessing the repo
WARMUP_VOICE = "af_heart"
LANGS = ("a", "b")  # American and British English: the only languages with native token timestamps here
SELFTEST_TEXT = "Kokoro is ready. The quick brown fox jumps over the lazy dog, and then it takes a short rest."


class Protocol:
    """The JSON-lines channel: a private duplicate of the original stdout."""

    def __init__(self, stream):
        self.stream = stream

    def send(self, message):
        # allow_nan=False: a NaN time must fail loudly here, not become invalid JSON on the client
        self.stream.write(json.dumps(message, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n")
        self.stream.flush()


def claim_protocol_stream():
    """Duplicate fd 1 for the protocol, then make fd 1 and sys.stdout write to stderr (covers C libraries like espeak too)."""
    stream = os.fdopen(os.dup(1), "w", buffering=1, encoding="utf-8")
    os.dup2(2, 1)
    sys.stdout = sys.stderr
    return Protocol(stream)


def configure_environment(home):
    """Offline by default (renders must never need the network); every value can still be overridden by the caller's environment."""
    os.environ.setdefault("HF_HOME", os.path.join(home, "hf"))
    os.environ.setdefault("HF_HUB_OFFLINE", "1")
    os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")  # only matters when device is mps
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")


def locked_model_dir(home):
    """The local model folder that `ideareel setup voice --model-dir` recorded, if any."""
    try:
        with open(os.path.join(home, "voice.lock.json"), encoding="utf-8") as handle:
            return json.load(handle).get("modelDir") or None
    except (OSError, ValueError):
        return None


def describe(exc):
    message = "%s: %s" % (type(exc).__name__, exc)
    lowered = message.lower()
    if "offline" in lowered or "localentrynotfound" in lowered or "cannot find the requested files" in lowered:
        message += " (a model or voice file is missing from the offline cache: run `ideareel setup voice`)"
    return message


def finite(value):
    """JSON-safe time: None or a finite float."""
    if value is None:
        return None
    value = float(value)
    return value if value - value == 0 else None  # NaN and inf both fail x - x == 0


def package_version(distribution, module):
    from importlib import metadata

    try:
        return metadata.version(distribution)
    except metadata.PackageNotFoundError:
        return str(getattr(module, "__version__", "unknown"))


class Engine:
    """One KModel shared by an American and a British KPipeline."""

    def __init__(self, device_request, model_dir=None):
        import kokoro
        import misaki
        import soundfile
        import torch
        from kokoro import KModel, KPipeline

        self.torch = torch
        self.soundfile = soundfile
        self.device = self.resolve_device(device_request)
        self.model_dir = model_dir
        if model_dir:
            # a local clone of hexgrad/Kokoro-82M (config.json, kokoro-v1_0.pth, voices/<id>.pt): no Hugging Face access at all
            model = KModel(repo_id=REPO_ID, config=os.path.join(model_dir, "config.json"), model=os.path.join(model_dir, "kokoro-v1_0.pth"))
            model = model.to(self.device).eval()
        else:
            model = KModel(repo_id=REPO_ID).to(self.device).eval()
        self.pipelines = {lang: KPipeline(lang_code=lang, repo_id=REPO_ID, model=model) for lang in LANGS}
        self.versions = {
            "python": platform.python_version(),
            "kokoro": package_version("kokoro", kokoro),
            "misaki": package_version("misaki", misaki),
            "torch": str(torch.__version__),
            "soundfile": package_version("soundfile", soundfile),
        }
        self.generate("Hello.", WARMUP_VOICE, 1.0, "a", 0)  # first call pays one-off setup costs (voice load, graph build)

    def voice_ref(self, voice):
        """A voice id for KPipeline: with a local model folder every single voice is its .pt file (Kokoro accepts a path ending in .pt)."""
        if not self.model_dir:
            return voice
        return ",".join(os.path.join(self.model_dir, "voices", part.strip() + ".pt") for part in voice.split(","))

    def resolve_device(self, requested):
        mps = bool(getattr(self.torch.backends, "mps", None)) and self.torch.backends.mps.is_available()
        if requested == "auto":
            return "mps" if mps else "cpu"
        if requested == "mps" and not mps:
            # an explicit choice must not silently turn into another device: the device is part of the cache key
            raise RuntimeError("device mps was requested but torch.backends.mps is not available")
        if requested not in ("cpu", "mps"):
            raise RuntimeError("unknown device %r (expected cpu, mps or auto)" % requested)
        return requested

    def generate(self, text, voice, speed, lang, seed):
        """Run Kokoro over `text` and return the concatenated audio tensor plus raw timing facts."""
        torch = self.torch
        torch.manual_seed(seed)  # the decoder draws random noise; seeding makes a line reproducible on one device
        pipeline = self.pipelines[lang]
        parts, chunks, tokens, durations, phonemes, graphemes = [], [], [], [], [], []
        offset = 0  # samples at 24 kHz: chunk starts are exact audio lengths, never sums of pred_dur
        # split_pattern=None: one pass over the whole line; Kokoro itself cuts at 510 phoneme characters
        for result in pipeline(text, voice=self.voice_ref(voice), speed=speed, split_pattern=None):
            output = result.output
            if output is None or output.audio is None:
                continue
            audio = output.audio.detach().cpu().float().reshape(-1)
            pred = [int(v) for v in output.pred_dur.tolist()] if output.pred_dur is not None else []
            count = int(audio.numel())
            shift = offset / SAMPLE_RATE  # token times are relative to their chunk; make them relative to the whole line
            for token in result.tokens or []:
                start, end = finite(token.start_ts), finite(token.end_ts)
                tokens.append(
                    {
                        "text": token.text,
                        "ws": token.whitespace or "",
                        "start_ts": None if start is None else start + shift,
                        "end_ts": None if end is None else end + shift,
                        "phonemes": token.phonemes,
                    }
                )
            chunks.append({"start": offset, "samples": count, "n_ps": len(result.phonemes), "n_dur": len(pred)})
            durations.extend(pred)
            phonemes.append(result.phonemes)
            graphemes.append(result.graphemes)
            parts.append(audio)
            offset += count
        if not parts:
            raise ValueError("Kokoro produced no audio for this text (is it only punctuation?)")
        return {
            "audio": torch.cat(parts),
            "samples": offset,
            "phonemes": "".join(phonemes),
            "pred_dur": durations,
            "tokens": tokens,
            "graphemes": "".join(graphemes),
            "chunks": chunks,
        }

    def write_wav(self, path, audio):
        """Atomic float WAV: written next to the target, then renamed, so a killed worker never leaves a truncated file."""
        part = path + ".part"
        self.soundfile.write(part, audio.numpy(), SAMPLE_RATE, subtype="FLOAT", format="WAV")
        os.replace(part, path)


def language_of(voice, requested):
    lang = requested or (voice.split(",")[0][:1])
    if lang not in LANGS:
        raise ValueError("only English voices are supported (ids starting with a or b); got voice %r" % voice)
    return lang


def serve(engine, request):
    """Handle one request dict and return the response dict."""
    started = time.perf_counter()
    text, out = request.get("text"), request.get("out")
    if not isinstance(text, str) or not text.strip():
        raise ValueError("request.text must be a non-empty string")
    if not isinstance(out, str) or not os.path.isabs(out):
        raise ValueError("request.out must be an absolute path")
    voice = request.get("voice") or WARMUP_VOICE
    lang = language_of(voice, request.get("lang"))
    speed = float(request.get("speed", 1.0))
    if not speed > 0:
        raise ValueError("request.speed must be positive")
    result = engine.generate(text, voice, speed, lang, int(request.get("seed", 0)))
    engine.write_wav(out, result["audio"])
    elapsed = time.perf_counter() - started
    return {
        "id": request.get("id"),
        "ok": True,
        "sr": SAMPLE_RATE,
        "samples": result["samples"],
        "phonemes": result["phonemes"],
        "pred_dur": result["pred_dur"],
        "tokens": result["tokens"],
        "graphemes": result["graphemes"],
        "chunks": result["chunks"],
        "rtf": elapsed / (result["samples"] / SAMPLE_RATE),
    }


def selftest(engine, protocol):
    started = time.perf_counter()
    result = engine.generate(SELFTEST_TEXT, WARMUP_VOICE, 1.0, "a", 0)
    elapsed = time.perf_counter() - started
    protocol.send(
        {
            "ok": True,
            "rtf": elapsed / (result["samples"] / SAMPLE_RATE),
            "device": engine.device,
            "sr": SAMPLE_RATE,
            "versions": engine.versions,
        }
    )
    return 0


def loop(engine, protocol):
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8")
    protocol.send({"event": "ready", "protocol": PROTOCOL, "device": engine.device, "versions": engine.versions})
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        request_id = None
        try:
            request = json.loads(line)
            request_id = request.get("id")
            protocol.send(serve(engine, request))
        except Exception as exc:  # one bad request must not take the worker down
            traceback.print_exc()
            protocol.send({"id": request_id, "ok": False, "error": describe(exc)})
    return 0  # stdin closed: the client is done


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--home", default=os.environ.get("IDEAREEL_HOME") or os.path.join(os.path.expanduser("~"), ".ideareel"))
    parser.add_argument("--device", default=os.environ.get("IDEAREEL_DEVICE") or "cpu", choices=("cpu", "mps", "auto"))
    parser.add_argument("--model-dir", default=os.environ.get("IDEAREEL_KOKORO_DIR") or None, help="a local clone of hexgrad/Kokoro-82M (default: the modelDir recorded in voice.lock.json, else the Hugging Face cache)")
    parser.add_argument("--selftest", action="store_true", help="synthesize one sentence, print one JSON line with the real-time factor, exit")
    args = parser.parse_args(argv)

    protocol = claim_protocol_stream()
    configure_environment(args.home)
    try:
        engine = Engine(args.device, args.model_dir or locked_model_dir(args.home))
        return selftest(engine, protocol) if args.selftest else loop(engine, protocol)
    except Exception as exc:  # loading the model, or the self-test itself, failed; per-request errors never get here
        traceback.print_exc()
        protocol.send({"ok": False, "error": describe(exc)} if args.selftest else {"event": "fatal", "error": describe(exc)})
        return 1


if __name__ == "__main__":
    sys.exit(main())
