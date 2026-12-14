# Sound Cutter

A desktop sound design editor built with Tauri. Drop in a recording, paste a link to one, or make a sound from noise or with AI. Let it find and name every sound, shape them with a device rack (EQ, compressor, limiter, transient shaper, saturation, reverb and more), and export each one as its own WAV file.

![Smart cut](docs/screenshots/02-detect.png)

![Link pool](docs/screenshots/06-link-pool.png)

![Device rack](docs/screenshots/07-rack.png)

![AI sounds](docs/screenshots/09-ai-generate.png)

## What it does

**Smart cut**
- Finds separate sounds using a silence gate with hysteresis, and can also split sounds that touch each other at their transients (spectral flux onset detection).
- Names each clip by what it sounds like: `boom`, `impact`, `thud`, `hit`, `click`, `pluck`, `tone`, `whoosh`, `riser`, `downer`, `noise`, `rumble`, `texture`. Pitched sounds get their note (for example `pluck_e4_dark_01`), and every name gets a brightness tag.
- Clips show as colored regions above the waveform. You can drag their edges, split them at the cursor, add one from a selection, rename them, and tick the ones to export.

**Editing**
- Cut, copy, paste, delete, crop, and trim silence.
- Fade in and out with linear, exponential, logarithmic or S-curve shapes.
- Gain, normalize, silence, reverse, invert polarity and remove DC offset.
- Varispeed by semitones, mono, stereo and swap channels.
- Undo and redo (40 steps). Every edit works on the selection, or on the whole file when nothing is selected.

**EQ (in the style of Ableton's EQ Eight)**
- 8 bands: low cut, low shelf, bell, notch, high shelf and high cut. The cuts have 12, 24 or 48 dB/oct slopes.
- A visual curve with a live spectrum. Drag a node to set frequency and gain, scroll on it to change Q, double-click it to toggle the band, and double-click empty space to add a bell.
- Preview while playing, then Apply.

**Multiband compression**
- 3 bands split by Linkwitz-Riley crossovers that sum back flat.
- Each band compresses downward above its threshold, and either compresses upward or expands below it. Each band also has attack, release, knee, makeup gain, and solo/mute/bypass.
- A transfer curve and gain reduction meter for each band.
- Presets: Neutral, Glue, Punch, Squash (an aggressive upward and downward style) and Tame highs.

**Device rack**
- A chain of devices, like a track's device view in a DAW. Add, reorder, switch off and remove devices, see each one's gain reduction, then Preview or Apply to the selection or the whole file.
- Devices: EQ Eight, Filter (low, high or band pass, 12 or 24 dB/oct), Compressor (peak or RMS, knee, sidechain low cut, parallel mix), Transient Shaper (attack and sustain in the style of SPL's Transient Designer), Multiband, Saturator (soft, tape, tube, hard and wavefolding, 4x oversampled), Gate (with hold and hysteresis), Limiter (lookahead brickwall that never goes over its ceiling), Utility (gain, width, pan, mono bass, polarity), Reverb, Delay (ping-pong) and Bitcrusher.
- Tail: extra seconds added after the sound so reverb and delay ring out, when you apply to the whole file or export.
- Ready-made chains: Punchy impact, Gunshot crack, Distant explosion, Radio voice (the 300-3200 Hz radio band the Ashes Unto Shadows voices use), Heavy engine, Clean UI click, Loud master and Lo-fi glitch.

**Noise and textures**
- White, pink, brown, blue, violet and velvet noise, with a filter that can sweep, an envelope (flat, decay, burst, swell), flutter, gusts and crackle. Same seed, same sound; "New variation" rolls a new one.
- 28 presets: basic colours, wind, howling wind, rain, fire, surf, battlefield rumble, turbine whine, jet roar, rotor wash, steam, air brake, riser, downer, whoosh, explosion tail, debris, snare body, air burst, radio static, radio squelch, tape hiss and a UI tick. Loop presets come out ready to loop.

**AI sounds**
- Describe a sound and generate it with a Hugging Face text-to-audio model running on your own GPU through `ai-server/` (see [ai-server/README.md](ai-server/README.md)). The default model is [MOSS-SoundEffect v2.0](https://huggingface.co/OpenMOSS-Team/MOSS-SoundEffect-v2.0): 48 kHz, up to 30 s, Apache-2.0, so the results can ship in a commercial game. Stable Audio Open 1.0 is there as an alternative.
- 35 prompt starters for a modern military RTS: tank and autocannon fire, rifles, missiles and intercepts, explosions and armour hits, tank, IFV, helicopter and jet engine loops, flybys, ambience, radio and UI sounds.
- Variations, seed, steps, guidance and length. Each result opens as a new file, trimmed, normalized and, for loops, crossfaded so it repeats cleanly. The originals are kept in the app's `generated` folder.

**Loops**
- Make loop crops to the selection and crossfades the end into the start, using the audio just after the selection when there is some, so engine, rotor and ambience loops repeat without a click.

**Export**
- Exports the ticked clips, the selection, or the whole file as 16-bit, 24-bit or 32-bit float WAV, named after each clip, into a folder you choose. Existing files are never overwritten unless you turn that on.
- Optional processing on export: run it through the EQ, multiband or the whole rack, trim silence, convert to mono, change the sample rate, normalize, and add short anti-click fades at the ends.

**Drop a link, get a folder of sounds**
- Drop a link anywhere on the window, paste it with Ctrl+V, or paste it in the box at the top of the Links tab. Sound Cutter pulls the audio behind it, cuts it into separate sounds with your Smart cut settings, and saves each sound as its own WAV in the folder you chose. Each source file gets its own sub-folder, with sounds named by what they sound like (`door-hits/door-hits_hit_bright_01.wav`).
- The whole source is saved next to its sounds as `<name>_full.wav` (you can turn that off), and the file opens in the editor with its sounds marked so you can fix a cut and export again. Files are written with your Export settings (bit depth, normalize, rack and so on).
- Turn off **Split into sounds** to just pull and open, as before.

![Drop a link](docs/screenshots/10-drop-link.png)

**Link pool**
- Paste links and Sound Cutter pulls the audio behind them, then opens it ready to cut. A link straight to an audio file (MP3, WAV, OGG, FLAC, M4A, AIFF) is downloaded as is. For a web page or a podcast feed, it downloads the audio files the page serves directly: `<audio>` and `<source>` tags, links to audio files, `og:audio` tags and feed enclosures.
- Streaming platforms such as YouTube, SoundCloud, Spotify, Bandcamp and Apple Music don't allow downloads, so their links are skipped with a short note. Streaming playlists (HLS and DASH) are skipped too. No cookies or sign-ins are sent, and a page that asks for a sign-in is skipped.
- Pulled files are saved in the app's `pulled` folder. Links keep their titles, notes and tags, and you can search them, open them in the browser and copy them. The list is stored in `links.json` in the app's data folder.
- Only pull audio you have the right to use.

## Running it

You need Node 20 or later and Rust (stable), plus the Tauri system packages for your OS. See https://v2.tauri.app/start/prerequisites/ for those.

```
npm install
npm run tauri dev
```

To build an installer for your machine:

```
npm run tauri build
```

The UI also runs in a plain browser for quick testing. There, files open through a file picker, exports download, links are kept in local storage, and pulling audio from links is off:

```
npm run dev
```

You can also open files from the command line: `sound-cutter path/to/file.wav`. WAV opens natively. MP3, FLAC, OGG and other formats open through the system's audio decoder.

### Tests

```
npm test                      # DSP, rack devices, noise, smart cut, naming and editing tests (Vitest)
cd src-tauri && cargo test    # file naming, links, link pulling and AI client tests
cd ai-server && python -m unittest test_server.py   # AI server tests (no GPU needed)
node scripts/make-demo-wav.mjs   # writes demo/sfx-demo.wav, a test strip of 9 sounds
```

## Shortcuts

| Key | Action |
| --- | --- |
| Space | Play or stop |
| L | Loop on or off |
| Ctrl+Z / Ctrl+Y | Undo / redo |
| Ctrl+X / C / V | Cut / copy / paste. Ctrl+V with a link on the clipboard pulls and splits it |
| Delete | Delete the selection |
| Ctrl+A | Select all |
| Ctrl+O | Open files |
| D | Detect clips |
| C | Add a clip from the selection |
| S | Split the clip at the cursor |
| + / - / Z / F | Zoom in / out / to the selection / to fit |
| Home / End | Go to the start or the end |
| Esc | Clear the selection |
| Ctrl+scroll | Zoom the waveform |

## How it's built

- `src/dsp/` holds all the audio processing in plain TypeScript: biquads, EQ, dynamics, multiband, the rack devices (`fx.ts`, `rack.ts`), noise (`noise.ts`), FFT, analysis, smart cut, clip naming, edits and the WAV codec.
- `src/components/` holds the React UI: the waveform, the EQ, multiband, rack, generate, smart cut, export and links panels. `src/ai/prompts.ts` holds the game sound prompts.
- `src/autosplit.ts` plans the drop-a-link split: links in dropped text, folder names and the clips for each file.
- `src/platform.ts` switches between Tauri commands and browser fallbacks.
- `src-tauri/` is the Rust side. It reads files, writes exports with safe file names, stores the links, pulls audio from them (`src-tauri/src/pull.rs`) and talks to the AI server (`src-tauri/src/ai.rs`).
- `ai-server/` is a small Python server that runs the AI model.

## Still to do

- Spectral view and spectral editing.
- More than 3 multiband bands, and sidechain from another file.
- Real-time rack playback. The rack renders the sound first, then plays it.
- Batch processing a whole folder in one go.
- Export to FLAC, MP3 or OGG.
- A user-trainable clip naming model. The current naming is rule based.
- Signed release builds. `.github/workflows/release.yml` is set up to build installers for Windows, macOS and Linux when you run it by hand.
