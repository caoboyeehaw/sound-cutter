import { AudioData, lengthOf } from "./audio";

export type WavFormat = "pcm16" | "pcm24" | "float32";

/** Encode planar float audio as a RIFF/WAVE file. Samples are clipped to [-1, 1] for integer formats. */
export function encodeWav(audio: AudioData, format: WavFormat = "pcm24"): Uint8Array {
  const numCh = audio.channels.length;
  const n = lengthOf(audio);
  const bytesPerSample = format === "pcm16" ? 2 : format === "pcm24" ? 3 : 4;
  const blockAlign = numCh * bytesPerSample;
  const dataSize = n * blockAlign;
  const buf = new ArrayBuffer(44 + dataSize);
  const v = new DataView(buf);
  const u8 = new Uint8Array(buf);
  const str = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i));
  };
  str(0, "RIFF");
  v.setUint32(4, 36 + dataSize, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, format === "float32" ? 3 : 1, true);
  v.setUint16(22, numCh, true);
  v.setUint32(24, audio.sampleRate, true);
  v.setUint32(28, audio.sampleRate * blockAlign, true);
  v.setUint16(32, blockAlign, true);
  v.setUint16(34, bytesPerSample * 8, true);
  str(36, "data");
  v.setUint32(40, dataSize, true);

  let off = 44;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < numCh; c++) {
      const s = audio.channels[c][i];
      if (format === "float32") {
        v.setFloat32(off, s, true);
        off += 4;
      } else {
        const x = Math.max(-1, Math.min(1, s));
        if (format === "pcm16") {
          v.setInt16(off, Math.round(x < 0 ? x * 32768 : x * 32767), true);
          off += 2;
        } else {
          let iv = Math.round(x < 0 ? x * 8388608 : x * 8388607);
          if (iv < 0) iv += 0x1000000;
          u8[off] = iv & 0xff;
          u8[off + 1] = (iv >> 8) & 0xff;
          u8[off + 2] = (iv >> 16) & 0xff;
          off += 3;
        }
      }
    }
  }
  return u8;
}

/** Decode a RIFF/WAVE file (PCM 8/16/24/32 bit, IEEE float 32/64, WAVE_FORMAT_EXTENSIBLE). */
export function decodeWav(bytes: Uint8Array | ArrayBuffer): AudioData {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const tag = (off: number) => String.fromCharCode(u8[off], u8[off + 1], u8[off + 2], u8[off + 3]);
  if (u8.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("Not a WAV file");

  let off = 12;
  let fmt: { code: number; ch: number; rate: number; bits: number; align: number } | null = null;
  let dataOff = -1;
  let dataLen = 0;
  while (off + 8 <= u8.length) {
    const id = tag(off);
    const size = v.getUint32(off + 4, true);
    const body = off + 8;
    if (id === "fmt ") {
      let code = v.getUint16(body, true);
      const ch = v.getUint16(body + 2, true);
      const rate = v.getUint32(body + 4, true);
      const align = v.getUint16(body + 12, true);
      const bits = v.getUint16(body + 14, true);
      if (code === 0xfffe && size >= 40) code = v.getUint16(body + 24, true);
      fmt = { code, ch, rate, bits, align };
    } else if (id === "data") {
      dataOff = body;
      dataLen = Math.min(size, u8.length - body);
      break;
    }
    off = body + size + (size & 1);
  }
  if (!fmt) throw new Error("WAV file has no fmt chunk");
  if (dataOff < 0) throw new Error("WAV file has no data chunk");
  const { code, ch, rate, bits } = fmt;
  const bps = bits / 8;
  const align = fmt.align || ch * bps;
  if (code !== 1 && code !== 3) throw new Error(`Unsupported WAV encoding (format ${code})`);
  if (code === 3 && bits !== 32 && bits !== 64) throw new Error(`Unsupported float bit depth ${bits}`);
  if (code === 1 && ![8, 16, 24, 32].includes(bits)) throw new Error(`Unsupported PCM bit depth ${bits}`);

  const frames = Math.floor(dataLen / align);
  const channels: Float32Array[] = [];
  for (let c = 0; c < ch; c++) channels.push(new Float32Array(frames));
  for (let i = 0; i < frames; i++) {
    const base = dataOff + i * align;
    for (let c = 0; c < ch; c++) {
      const p = base + c * bps;
      let s: number;
      if (code === 3) s = bits === 32 ? v.getFloat32(p, true) : v.getFloat64(p, true);
      else if (bits === 8) s = (u8[p] - 128) / 128;
      else if (bits === 16) s = v.getInt16(p, true) / 32768;
      else if (bits === 24) {
        let x = u8[p] | (u8[p + 1] << 8) | (u8[p + 2] << 16);
        if (x & 0x800000) x -= 0x1000000;
        s = x / 8388608;
      } else s = v.getInt32(p, true) / 2147483648;
      channels[c][i] = s;
    }
  }
  return { sampleRate: rate, channels };
}

export function isWav(bytes: Uint8Array): boolean {
  return bytes.length >= 12 && String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" && String.fromCharCode(...bytes.subarray(8, 12)) === "WAVE";
}
