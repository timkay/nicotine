import { Storage } from '../../storage.js';
import { memoryReader } from '../../text.js';

// Apple RTP PT 101: AAC-ELD-SBR, 48 kHz stereo, raw access units.
const configuration = new Uint8Array([0xf8, 0xe6, 0x51, 0x32, 0xe0, 0x00]);
export class Decoder {
  constructor() {
    const home = new Storage().environment('HOME');
    const candidates = nicotine.platform === 'windows' ? ['libfdk-aac-2.dll', 'fdk-aac.dll']
      : [home + '/.local/lib/libfdk-aac.so.2', '/usr/local/lib/libfdk-aac.so.2', 'libfdk-aac.so.2'];
    for (const path of candidates) {
      try {
        this.library = Native.library(path);
        this.handle = this.library.ptr.aacDecoder_Open(0, 1);
        if (Native.isNull(this.handle)) continue;
        const pointers = new BigUint64Array([Native.address(configuration.buffer)]), length = new Uint32Array([configuration.length]);
        if (this.library.aacDecoder_ConfigRaw(this.handle, pointers.buffer, length.buffer)) { this.close(); continue; }
        const libc = Native.library(nicotine.platform === 'windows' ? 'ucrtbase.dll' : 'libc.so.6');
        this.read = memoryReader(libc);
        this.output = new Int16Array(8192);
        return;
      } catch (_) { this.close(); }
    }
    throw Error('Mac audio needs a full FDK AAC library with AAC-ELD-SBR support. The stripped AAC-only package is insufficient.');
  }
  decode(bytes) {
    if (!this.handle || !bytes.length || bytes.length > 4096) return null;
    const input = bytes.slice(), pointers = new BigUint64Array([Native.address(input.buffer)]);
    const sizes = new Uint32Array([input.length]), valid = new Uint32Array([input.length]);
    if (this.library.aacDecoder_Fill(this.handle, pointers.buffer, sizes.buffer, valid.buffer)) return null;
    const status=this.library.aacDecoder_DecodeFrame(this.handle,this.output.buffer,this.output.length,0);
    if (status) {
      if (status===0x1002) return null; // AAC_DEC_NOT_ENOUGH_BITS while priming.
      this.errors=(this.errors||0)+1;
      if (this.errors>=10) throw Error('Mac audio decode failed (FDK status 0x'+status.toString(16)+').');
      return null;
    }
    this.errors=0;
    const pointer = this.library.ptr.aacDecoder_GetStreamInfo(this.handle);
    if (Native.isNull(pointer)) return null;
    const [sampleRate, frames, channels] = new Int32Array(this.read(pointer, 12));
    if (![24000, 48000].includes(sampleRate) || ![1, 2].includes(channels) || frames <= 0 || frames * channels > this.output.length) throw Error('Unsupported decoded audio format.');
    const pcm = new Float32Array(frames * channels);
    for (let index = 0; index < pcm.length; index++) pcm[index] = this.output[index] / 32768;
    return {sampleRate, channels, pcm};
  }
  close() {
    if (this.handle && !Native.isNull(this.handle)) this.library.void.aacDecoder_Close(this.handle);
    this.handle = null;
  }
}
