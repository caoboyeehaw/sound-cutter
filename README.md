# Sound Cutter

A desktop sound design editor built with Tauri. Drop in a recording or paste a link to one, let it find and name every sound in it, shape them with EQ and multiband compression, and export each one as its own WAV file.

![Smart cut](docs/screenshots/02-detect.png)

![Link pool](docs/screenshots/06-link-pool.png)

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

**Export**
- Exports the ticked clips, the selection, or the whole file as 16-bit, 24-bit or 32-bit float WAV, named after each clip, into a folder you choose. Existing files are never overwritten unless you turn that on.
- Optional processing on export: run it through the EQ and multiband, trim silence, convert to mono, change the sample rate, normalize, and add short anti-click fades at the ends.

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
npm test                      # DSP, smart cut, naming and editing tests (Vitest)
cd src-tauri && cargo test    # file naming and links storage tests
node scripts/make-demo-wav.mjs   # writes demo/sfx-demo.wav, a test strip of 9 sounds
```

## Shortcuts

| Key | Action |
| --- | --- |
| Space | Play or stop |
| L | Loop on or off |
| Ctrl+Z / Ctrl+Y | Undo / redo |
| Ctrl+X / C / V | Cut / copy / paste |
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

- `src/dsp/` holds all the audio processing in plain TypeScript: biquads, EQ, dynamics, multiband, FFT, analysis, smart cut, clip naming, edits and the WAV codec.
- `src/components/` holds the React UI: the waveform, the EQ, multiband, smart cut, export and links panels.
- `src/platform.ts` switches between Tauri commands and browser fallbacks.
- `src-tauri/` is the Rust side. It reads files, writes exports with safe file names, stores the links and pulls audio from them (`src-tauri/src/pull.rs`).

## Still to do

- Spectral view and spectral editing.
- More than 3 multiband bands, and sidechain.
- Batch processing a whole folder in one go.
- Export to FLAC, MP3 or OGG.
- A user-trainable clip naming model. The current naming is rule based.
- Signed release builds. `.github/workflows/release.yml` is set up to build installers for Windows, macOS and Linux when you run it by hand.
