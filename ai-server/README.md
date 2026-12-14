# AI sound server

Sound Cutter's **Generate → AI sounds** tab talks to this small server. It runs a text-to-audio model from
Hugging Face on your own GPU and sends the result back to the app as a WAV. Nothing leaves your computer
except the one-time model download from Hugging Face.

## Which model

| Model | Licence | Output | Why |
| --- | --- | --- | --- |
| **[MOSS-SoundEffect v2.0](https://huggingface.co/OpenMOSS-Team/MOSS-SoundEffect-v2.0)** (default) | Apache-2.0 | 48 kHz, up to 30 s | Newest open sound-effect model, strong on impacts, vehicles, weapons and ambience, and the licence allows commercial use in a game. |
| [Stable Audio Open 1.0](https://huggingface.co/stabilityai/stable-audio-open-1.0) (`--model stable-audio`) | Stability AI Community License | 44.1 kHz stereo, up to 47 s | Good alternative, also good at loops. Free for commercial use only under $1M yearly revenue, and you must accept the licence on Hugging Face first. |

Models with non-commercial licences (Sony Woosh, AudioGen, AudioLDM 2, Tango) are left out on purpose,
because Ashes Unto Shadows needs assets it can ship.

## Setup (once)

You need an NVIDIA GPU (8 GB of VRAM or more should be comfortable for a 1.3B model in bfloat16; this hasn't been measured), Python 3.12 and Git.

```bash
cd ai-server
python -m venv .venv
# Windows: .venv\Scripts\activate      macOS/Linux: source .venv/bin/activate
git clone https://github.com/OpenMOSS/MOSS-TTS.git
pip install --extra-index-url https://download.pytorch.org/whl/cu128 -e "MOSS-TTS/moss_soundeffect_v2[torch-cu128]"
```

For Stable Audio Open instead (or as well):

```bash
pip install --extra-index-url https://download.pytorch.org/whl/cu128 torch diffusers transformers accelerate soundfile torchsde
huggingface-cli login     # then accept the licence on the model page
```

## Start

```bash
python server.py                       # MOSS-SoundEffect v2.0 on http://127.0.0.1:7865
python server.py --model stable-audio  # Stable Audio Open 1.0
python server.py --model test          # no GPU: placeholder sounds, to try the app
```

Or double-click `start.bat` (Windows) / run `./start.sh`. The first generation downloads the weights
(several GB) and can take a few minutes while the model loads and compiles. Later sounds are much faster.

If PyTorch reports TorchDynamo or Triton errors, start it with `TORCHDYNAMO_DISABLE=1` set.

### On another computer

To use a GPU machine on your network, start it with a token and point the app's
**Generate → AI sounds → Settings** at it:

```bash
python server.py --host 0.0.0.0 --token pick-a-long-secret
```

The server refuses to listen on the network without `--token`.

## API

- `GET /health` → `{"ok": true, "model": "...", "license": "...", "sampleRate": 48000, "maxSeconds": 30}`
- `POST /generate` with `{"prompt", "negativePrompt", "seconds", "steps", "cfg", "seed"}` → `audio/wav`

Run the tests with `python -m unittest test_server.py` (uses the test backend, no GPU needed).
