#!/usr/bin/env python3
"""Download the Kokoro-82M weights and the cast voices into ~/.ideareel/hf and record what was fetched.

This is the only step that needs the network (`ideareel setup voice` runs it after asking the owner). The worker itself runs with
HF_HUB_OFFLINE=1, so a voice that is not listed in VOICES (or passed with --voices) fails at synthesis time instead of downloading.

Writes <home>/voice.lock.json: the snapshot sha and the installed package versions. The TypeScript engine hashes them into its
fingerprint WITHOUT starting the worker, so cache keys are the same whether or not a run had to synthesize anything.
"""
from __future__ import annotations

import argparse
import json
import os
import sys

REPO_ID = "hexgrad/Kokoro-82M"
WEIGHTS = "kokoro-v1_0.pth"  # ~327 MB
# Every kokoro voice id used by packages/catalog/assets/voices.yaml (each .pt is ~0.5 MB). Add a voice here, then rerun setup.
VOICES = ["af_heart", "af_bella", "af_nicole", "am_michael", "am_fenrir", "am_puck", "bf_emma", "bm_george"]
LOCK_SCHEMA = "ideareel.voice-lock/1"


def installed_version(distribution):
    from importlib import metadata

    try:
        return metadata.version(distribution)
    except metadata.PackageNotFoundError:
        return "unknown"


def write_lock(home, lock):
    os.makedirs(home, exist_ok=True)
    target = os.path.join(home, "voice.lock.json")
    with open(target + ".part", "w", encoding="utf-8") as handle:
        json.dump(lock, handle, indent=2, sort_keys=True)
        handle.write("\n")
    os.replace(target + ".part", target)
    return target


def use_local(home, model_dir, voices):
    """Check a local clone has everything and record it in the lock; nothing is downloaded or copied."""
    import subprocess

    wanted = ["config.json", WEIGHTS] + ["voices/%s.pt" % v for v in voices]
    missing = [name for name in wanted if not os.path.isfile(os.path.join(model_dir, name))]
    if missing:
        print("prefetch: %s lacks %s (a git clone needs `git lfs pull` to fetch the large files)" % (model_dir, ", ".join(missing)), file=sys.stderr)
        return 1
    if os.path.getsize(os.path.join(model_dir, WEIGHTS)) < 1_000_000:
        print("prefetch: %s is only a Git LFS pointer, not the weights: run `git lfs pull` inside the clone" % os.path.join(model_dir, WEIGHTS), file=sys.stderr)
        return 1
    revision = "local"
    try:
        revision = subprocess.run(["git", "-C", model_dir, "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip() or "local"
    except (OSError, subprocess.CalledProcessError):
        pass
    lock = {
        "schema": LOCK_SCHEMA,
        "repo": REPO_ID,
        "revision": revision,
        "modelDir": model_dir,
        "voices": voices,
        "versions": {name: installed_version(name) for name in ("kokoro", "misaki", "torch")},
    }
    target = write_lock(home, lock)
    print(json.dumps({"ok": True, "lock": target, "revision": revision, "voices": voices, "modelDir": model_dir}))
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--home", default=os.environ.get("IDEAREEL_HOME") or os.path.join(os.path.expanduser("~"), ".ideareel"))
    parser.add_argument("--model-dir", default=None, help="use this local clone of hexgrad/Kokoro-82M instead of downloading (no network needed)")
    parser.add_argument("--voices", default=",".join(VOICES), help="comma-separated voice ids (default: the VOICES constant)")
    args = parser.parse_args(argv)
    voices = [v.strip() for v in args.voices.split(",") if v.strip()]

    if args.model_dir:
        return use_local(args.home, os.path.abspath(os.path.expanduser(args.model_dir)), voices)

    # Same cache the worker reads (it uses setdefault too, so an explicit HF_HOME wins in both). Must be set before huggingface_hub
    # is imported: it reads the environment once at import time.
    os.environ.setdefault("HF_HOME", os.path.join(args.home, "hf"))
    os.environ["HF_HUB_OFFLINE"] = "0"
    from huggingface_hub import snapshot_download

    wanted = ["config.json", WEIGHTS] + ["voices/%s.pt" % v for v in voices]
    snapshot = snapshot_download(repo_id=REPO_ID, allow_patterns=wanted)
    missing = [name for name in wanted if not os.path.exists(os.path.join(snapshot, name))]
    if missing:
        print("prefetch: the snapshot %s lacks %s (unknown voice id?)" % (snapshot, ", ".join(missing)), file=sys.stderr)
        return 1

    lock = {
        "schema": LOCK_SCHEMA,
        "repo": REPO_ID,
        "revision": os.path.basename(os.path.normpath(snapshot)),  # snapshots/<commit sha>
        "voices": voices,
        "versions": {name: installed_version(name) for name in ("kokoro", "misaki", "torch")},
    }
    os.makedirs(args.home, exist_ok=True)
    target = os.path.join(args.home, "voice.lock.json")
    with open(target + ".part", "w", encoding="utf-8") as handle:
        json.dump(lock, handle, indent=2, sort_keys=True)
        handle.write("\n")
    os.replace(target + ".part", target)
    print(json.dumps({"ok": True, "lock": target, "revision": lock["revision"], "voices": voices}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
