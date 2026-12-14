import type { AudioData } from "../dsp/audio";
import { decodeWav, isWav } from "../dsp/wav";

let ctx: OfflineAudioContext | null = null;

/** WAV files are decoded exactly by our own reader; everything else by the web view's decoder. */
export async function decodeAudio(bytes: Uint8Array): Promise<AudioData> {
  if (isWav(bytes)) {
    try {
      return decodeWav(bytes);
    } catch {
      // Fall through to the platform decoder for unusual WAV encodings.
    }
  }
  ctx ??= new OfflineAudioContext(1, 1, 44100);
  const copy = bytes.slice().buffer;
  const buf = await ctx.decodeAudioData(copy);
  const channels: Float32Array[] = [];
  for (let c = 0; c < buf.numberOfChannels; c++) channels.push(new Float32Array(buf.getChannelData(c)));
  return { sampleRate: buf.sampleRate, channels };
}
