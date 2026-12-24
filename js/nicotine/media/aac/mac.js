import { memoryReader, outputPointer } from '../../text.js';

const fourcc = text => [...text].reduce((value, letter) => value * 256 + letter.charCodeAt(0), 0);
function format(codec, pcm) {
  const bytes = new ArrayBuffer(40), view = new DataView(bytes);
  view.setFloat64(0, 48000.0, true); view.setUint32(8, fourcc(codec), true);
  view.setUint32(12, pcm ? 9 : 0, true); // Packed Float32, or compressed.
  view.setUint32(16, pcm ? 8 : 0, true); view.setUint32(20, pcm ? 1 : 480, true);
  view.setUint32(24, pcm ? 8 : 0, true); view.setUint32(28, 2, true); view.setUint32(32, pcm ? 32 : 0, true);
  return bytes;
}
export class Decoder {
  constructor() {
    this.library = Native.library('/System/Library/Frameworks/AudioToolbox.framework/AudioToolbox');
    this.libc = Native.library('/usr/lib/libSystem.B.dylib'); this.read = memoryReader(this.libc);
    const converter = new ArrayBuffer(8);
    if (this.library.AudioConverterNew(format('aacf', false), format('lpcm', true), converter)) throw Error('AudioToolbox cannot open Apple AAC-ELD-SBR.');
    this.handle = outputPointer(converter);
    try {
      // MPEG-4 ES descriptor with Apple's six-byte AudioSpecificConfig.
      const cookie = new Uint8Array([3,128,128,128,38,0,0,0,4,128,128,128,24,64,20,0,24,0,0,1,56,128,0,0,0,0,5,128,128,128,6,248,230,81,50,224,0,6,128,128,128,1,2]);
      if (this.library.AudioConverterSetProperty(this.handle, fourcc('dmgc'), cookie.length, cookie.buffer)) throw Error('AudioToolbox rejected Apple audio configuration.');
      this.output = new Float32Array(480 * 2);
      this.description = new ArrayBuffer(16);
      this.callback = Native.callback.i32(null, null, null, null, null, (converter_, packets, buffers, descriptions, user) => {
        const count = new Uint32Array([this.input ? 1 : 0]);
        this.libc.void.memcpy(packets, count.buffer, 4n);
        if (!this.input) return 1; // No more input; return any completed PCM.
        const list = new DataView(this.read(buffers, 24));
        list.setUint32(8, 2, true); list.setUint32(12, this.input.length, true);
        list.setBigUint64(16, Native.address(this.input.buffer), true);
        this.libc.void.memcpy(buffers, list.buffer, 24n);
        new DataView(this.description).setUint32(12, this.input.length, true);
        if (!Native.isNull(descriptions)) this.libc.void.memcpy(descriptions, new BigUint64Array([Native.address(this.description)]).buffer, 8n);
        this.input = null;
        return 0;
      });
    } catch (error) { this.close(); throw error; }
  }
  decode(bytes) {
    if (!bytes.length || bytes.length > 4096 || !this.handle) return null;
    this.input = bytes.slice(); this.inputKeep = this.input;
    const list = new ArrayBuffer(24), view = new DataView(list), packets = new Uint32Array([480]);
    view.setUint32(0, 1, true); view.setUint32(8, 2, true); view.setUint32(12, this.output.byteLength, true);
    view.setBigUint64(16, Native.address(this.output.buffer), true);
    const status = this.library.AudioConverterFillComplexBuffer(this.handle, this.callback, null, packets.buffer, list, null);
    this.input = this.inputKeep = null;
    if ((status !== 0 && status !== 1) || !packets[0]) return null;
    const size = view.getUint32(12, true);
    if (size > this.output.byteLength || size % 8) throw Error('Invalid AudioToolbox output size.');
    return {sampleRate: 48000, channels: 2, pcm: this.output.slice(0, size / 4)};
  }
  close() {
    if (this.handle) this.library.AudioConverterDispose(this.handle);
    this.handle = null; this.callback = null; this.input = this.inputKeep = null;
  }
}
