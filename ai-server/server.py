#!/usr/bin/env python3
"""
Sound Cutter AI server: runs a text-to-audio model from Hugging Face and serves it to the app.

    python server.py --model moss            # MOSS-SoundEffect v2.0 (Apache-2.0), the default
    python server.py --model stable-audio    # Stable Audio Open 1.0 (Stability AI Community License)
    python server.py --model test            # no GPU, no downloads: synthesizes a placeholder sound

Endpoints
    GET  /health    -> {"ok": true, "model": ..., "sampleRate": ..., "maxSeconds": ..., "license": ...}
    POST /generate  {"prompt", "negativePrompt", "seconds", "steps", "cfg", "seed"} -> audio/wav

Only the standard library is needed for the server itself; the model backends need torch and the
model's own package (see README.md).
"""
from __future__ import annotations

import argparse
import hmac
import inspect
import io
import json
import math
import os
import random
import struct
import sys
import tempfile
import threading
import time
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MAX_BODY = 64 * 1024
MAX_PROMPT = 2000
DEV_ORIGINS = {"http://localhost:1420", "http://127.0.0.1:1420", "tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"}


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def wav_bytes(channels: list[list[float]], rate: int) -> bytes:
    """16-bit PCM WAV from float channels in -1..1."""
    n = len(channels[0]) if channels else 0
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(len(channels))
        w.setsampwidth(2)
        w.setframerate(rate)
        frames = bytearray()
        for i in range(n):
            for ch in channels:
                v = max(-1.0, min(1.0, ch[i]))
                frames += struct.pack("<h", int(v * 32767))
        w.writeframes(bytes(frames))
    return buf.getvalue()


# --------------------------------------------------------------------------- backends


class TestBackend:
    """Deterministic placeholder sound so the app can be tried without a GPU."""

    name = "test"
    model_id = "built-in test tone"
    license = "n/a"
    sample_rate = 48000
    max_seconds = 30.0

    def generate(self, prompt: str, negative: str, seconds: float, steps: int, cfg: float, seed: int) -> bytes:
        rnd = random.Random(f"{prompt}|{seed}")
        rate = self.sample_rate
        n = max(1, int(seconds * rate))
        base = 60 + rnd.random() * 400
        decay = 0.15 + rnd.random() * 1.5
        left, right = [], []
        lp_l = lp_r = 0.0
        for i in range(n):
            t = i / rate
            env = math.exp(-t / decay) * min(1.0, t / 0.003)
            tone = math.sin(2 * math.pi * base * t * (1 + 0.5 * math.exp(-t * 8)))
            lp_l += 0.2 * (rnd.uniform(-1, 1) - lp_l)
            lp_r += 0.2 * (rnd.uniform(-1, 1) - lp_r)
            left.append(0.6 * env * (0.6 * tone + 0.8 * lp_l))
            right.append(0.6 * env * (0.6 * tone + 0.8 * lp_r))
        return wav_bytes([left, right], rate)


class MossBackend:
    """MOSS-SoundEffect v2.0 by OpenMOSS: 48 kHz, up to 30 s, Apache-2.0."""

    name = "moss"
    model_id = "OpenMOSS-Team/MOSS-SoundEffect-v2.0"
    license = "Apache-2.0"
    sample_rate = 48000
    max_seconds = 30.0

    def __init__(self, device: str):
        import torch  # noqa: F401
        from moss_soundeffect_v2 import MossSoundEffectPipeline

        self.torch = torch
        dtype = torch.bfloat16 if device.startswith("cuda") else torch.float32
        log(f"Loading {self.model_id} on {device} (the first run downloads the weights)…")
        self.pipe = MossSoundEffectPipeline.from_pretrained(self.model_id, torch_dtype=dtype, device=device)
        try:
            self.params = set(inspect.signature(self.pipe.__call__).parameters)
        except (TypeError, ValueError):
            self.params = set()

    def generate(self, prompt, negative, seconds, steps, cfg, seed) -> bytes:
        self.torch.manual_seed(seed)
        kwargs = dict(prompt=prompt, seconds=seconds, num_inference_steps=steps, cfg_scale=cfg)
        # Only pass options this version of the pipeline accepts.
        if negative and "negative_prompt" in self.params:
            kwargs["negative_prompt"] = negative
        if "sigma_shift" in self.params:
            kwargs["sigma_shift"] = 5.0
        audio = self.pipe(**kwargs)
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "out.wav")
            self.pipe.save_audio(audio, path)
            with open(path, "rb") as f:
                return f.read()


class StableAudioBackend:
    """Stable Audio Open 1.0 through diffusers: 44.1 kHz stereo, up to 47 s.
    Stability AI Community License: free commercial use under $1M yearly revenue; the model is gated on Hugging Face."""

    name = "stable-audio"
    model_id = "stabilityai/stable-audio-open-1.0"
    license = "Stability AI Community License"
    max_seconds = 47.0

    def __init__(self, device: str):
        import numpy as np
        import torch
        from diffusers import StableAudioPipeline

        self.np, self.torch, self.device = np, torch, device
        dtype = torch.float16 if device.startswith("cuda") else torch.float32
        log(f"Loading {self.model_id} on {device} (the first run downloads the weights)…")
        self.pipe = StableAudioPipeline.from_pretrained(self.model_id, torch_dtype=dtype).to(device)
        self.sample_rate = int(self.pipe.vae.sampling_rate)

    def generate(self, prompt, negative, seconds, steps, cfg, seed) -> bytes:
        g = self.torch.Generator(self.device).manual_seed(seed)
        out = self.pipe(
            prompt,
            negative_prompt=negative or "Low quality.",
            num_inference_steps=steps,
            guidance_scale=cfg,
            audio_end_in_s=seconds,
            num_waveforms_per_prompt=1,
            generator=g,
        ).audios
        data = out[0].T.float().cpu().numpy()  # (samples, channels)
        peak = float(self.np.abs(data).max()) or 1.0
        if peak > 1.0:
            data = data / peak
        return wav_bytes([list(map(float, data[:, c])) for c in range(data.shape[1])], self.sample_rate)


BACKENDS = {"moss": MossBackend, "stable-audio": StableAudioBackend, "test": TestBackend}


# --------------------------------------------------------------------------- HTTP


def make_handler(backend, token: str, origins: set[str]):
    lock = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        server_version = "SoundCutterAI/1"

        def log_message(self, fmt, *args):  # quieter default logging
            pass

        def cors(self):
            origin = self.headers.get("Origin")
            if origin and origin in origins:
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
                self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
                self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")

        def reply(self, code: int, body: bytes, ctype: str):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.cors()
            self.end_headers()
            self.wfile.write(body)

        def error(self, code: int, msg: str):
            self.reply(code, json.dumps({"error": msg}).encode(), "application/json")

        def authorized(self) -> bool:
            if not token:
                return True
            got = self.headers.get("Authorization", "")
            return hmac.compare_digest(got.encode(), f"Bearer {token}".encode())

        def do_OPTIONS(self):
            self.send_response(204)
            self.cors()
            self.end_headers()

        def do_GET(self):
            if not self.authorized():
                return self.error(401, "bad token")
            if self.path.rstrip("/") == "/health":
                info = {
                    "ok": True,
                    "model": backend.model_id,
                    "backend": backend.name,
                    "license": backend.license,
                    "sampleRate": backend.sample_rate,
                    "maxSeconds": backend.max_seconds,
                    "busy": lock.locked(),
                }
                return self.reply(200, json.dumps(info).encode(), "application/json")
            self.error(404, "not found")

        def do_POST(self):
            if not self.authorized():
                return self.error(401, "bad token")
            if self.path.rstrip("/") != "/generate":
                return self.error(404, "not found")
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0 or length > MAX_BODY:
                return self.error(400, "request too large or empty")
            try:
                req = json.loads(self.rfile.read(length))
                prompt = str(req.get("prompt", "")).strip()[:MAX_PROMPT]
                negative = str(req.get("negativePrompt", "") or "").strip()[:MAX_PROMPT]
                seconds = float(req.get("seconds", 5))
                steps = int(req.get("steps", 100))
                cfg = float(req.get("cfg", 4.0))
                seed = req.get("seed")
                seed = int(seed) if seed is not None else random.randrange(2**31)
            except (ValueError, TypeError, json.JSONDecodeError):
                return self.error(400, "bad request")
            if not prompt:
                return self.error(400, "Describe the sound first.")
            seconds = max(0.5, min(backend.max_seconds, seconds))
            steps = max(1, min(500, steps))
            cfg = max(0.0, min(20.0, cfg))
            if not lock.acquire(timeout=0.5):
                return self.error(503, "The AI server is busy with another sound. Try again when it's done.")
            try:
                t0 = time.time()
                log(f"generating {seconds:.1f}s, {steps} steps, seed {seed}: {prompt[:80]}")
                audio = backend.generate(prompt, negative, seconds, steps, cfg, seed)
                log(f"done in {time.time() - t0:.1f}s")
            except Exception as e:  # report model errors (out of memory etc.) to the app
                log("generation failed:", repr(e))
                return self.error(500, f"Generation failed: {e}")
            finally:
                lock.release()
            self.reply(200, audio, "audio/wav")

    return Handler


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--model", choices=sorted(BACKENDS), default="moss")
    ap.add_argument("--host", default="127.0.0.1", help="use 0.0.0.0 only on a GPU box you trust, together with --token")
    ap.add_argument("--port", type=int, default=7865)
    ap.add_argument("--token", default=os.environ.get("SOUND_CUTTER_AI_TOKEN", ""), help="require this bearer token")
    ap.add_argument("--device", default=None, help="cuda, cuda:1, mps or cpu (default: cuda if available)")
    ap.add_argument("--allow-origin", action="append", default=[], help="extra browser origin allowed to call the server")
    args = ap.parse_args(argv)

    if args.host not in ("127.0.0.1", "localhost", "::1") and not args.token:
        print("Refusing to listen on a network address without --token.", file=sys.stderr)
        return 2

    cls = BACKENDS[args.model]
    if cls is TestBackend:
        backend = TestBackend()
    else:
        device = args.device
        if device is None:
            import torch

            device = "cuda" if torch.cuda.is_available() else ("mps" if torch.backends.mps.is_available() else "cpu")
            if device == "cpu":
                log("No GPU found: generation on the CPU will be very slow.")
        backend = cls(device)

    origins = DEV_ORIGINS | set(args.allow_origin)
    httpd = ThreadingHTTPServer((args.host, args.port), make_handler(backend, args.token, origins))
    log(f"Sound Cutter AI server: {backend.model_id} ({backend.license}) on http://{args.host}:{args.port}")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
