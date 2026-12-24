// Reflected CRC-32 used by ZIP and gzip.
const table = Int32Array.from({length: 256}, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value;
});

function update(buffer, crc) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  for (const byte of bytes) crc = (crc >>> 8) ^ table[(crc ^ byte) & 255];
  return crc;
}

export function crc32(buffer, previous = 0) {
  return (update(buffer, previous ^ 0xffffffff) ^ 0xffffffff) >>> 0;
}

export class CRC32 {
  constructor() { this.value = 0xffffffff; }
  update(buffer) { this.value = update(buffer, this.value); }
  get checksum() { return (this.value ^ 0xffffffff) >>> 0; }
  digest() { return this.checksum.toString(16).padStart(8, '0'); }
}
