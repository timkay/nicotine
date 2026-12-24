import { joinBytes } from './bytes.js';

// Fixed-width archive fields can span successive input chunks.
export class ChunkReader {
  constructor(chunks) {
    this.chunks = chunks[Symbol.iterator]();
    this.block = new Uint8Array(0);
    this.offset = 0;
    this.start = 0;
  }
  get position() { return this.start + this.offset; }
  static fromBytes(bytes, offset = 0) {
    const input = new ChunkReader([]);
    input.block = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    input.offset = offset;
    return input;
  }
  // Leave the first unread byte at block[offset], skipping empty input chunks.
  fill() {
    while (this.offset >= this.block.length) {
      const next = this.chunks.next();
      if (next.done) return false;
      this.start += this.block.length;
      this.block = new Uint8Array(next.value);
      this.offset = 0;
    }
    return true;
  }
  // Consume the requested bytes if present. Without a visitor they are discarded.
  consume(remaining, visit) {
    while (remaining) {
      if (!this.fill()) return false;
      const take = Math.min(remaining, this.block.length - this.offset);
      if (visit) visit(this.block.subarray(this.offset, this.offset + take));
      this.offset += take;
      remaining -= take;
    }
    return true;
  }
  read(size) {
    const start = this.offset;
    if (start + size <= this.block.length) {
      this.offset += size;
      return this.block.subarray(start, start + size);
    }
    const parts = [];
    if (!this.consume(size, part => parts.push(part))) return null;
    return parts.length === 1 ? parts[0] : joinBytes(parts, size);
  }
  drain() {
    // Consume trailing input and propagate late read failures on every path.
    while (!this.chunks.next().done) { /* discard the rest of the input */ }
  }
}
