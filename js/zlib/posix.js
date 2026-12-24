import {bytePointer} from '../byte-pointer.js';

let library, loadedVersion;
function api() {
  return library ||= Native.library(nicotine.platform === 'macos' ? '/usr/lib/libz.1.dylib' : 'libz.so.1');
}

function zlibVersion() {
  return loadedVersion ||= api().ptr.zlibVersion();
}

function available() {
  try {
    // Native.library opens lazily upon the first symbol call.
    zlibVersion();
    return true;
  } catch (error) {
    if (error instanceof ReferenceError && error.message.startsWith('Cannot load library:')) return false;
    throw error;
  }
}

function release({stream, mode}) {
  if (mode === 1) library.deflateEnd(stream);
  else library.inflateEnd(stream);
}
const abandoned = new FinalizationRegistry(release);

class ZlibContext {
  constructor(mode, {windowBits, level, memLevel, strategy}) {
    const lib = api();
    // LP64 z_stream on Linux/macOS has eight-byte pointers and uLong fields.
    this.stream = new ArrayBuffer(112);
    this.fields = new DataView(this.stream);
    this.mode = mode;
    const version = zlibVersion();
    const status = mode === 1
      ? lib.deflateInit2_(this.stream, level, 8, windowBits, memLevel, strategy, version, 112)
      : lib.inflateInit2_(this.stream, windowBits, version, 112);
    if (status !== 0) throw Error('Cannot initialize zlib: ' + status);
    abandoned.register(this, {stream: this.stream, mode}, this);
  }

  write(flush, input, inputOffset, inputLength, output, outputOffset, outputLength) {
    if (!this.stream) throw Error('Zlib handle is closed');
    for (const [bytes, offset, length] of [[input, inputOffset, inputLength], [output, outputOffset, outputLength]]) {
      if (!ArrayBuffer.isView(bytes) || !Number.isInteger(offset) || !Number.isInteger(length)
          || offset < 0 || length < 0 || length > 0xffffffff || offset + length > bytes.byteLength)
        throw new RangeError('Invalid zlib buffer range');
    }
    const fields = this.fields;
    fields.setBigUint64(0, Native.address(input.buffer) + BigInt(input.byteOffset + inputOffset), true);
    fields.setUint32(8, inputLength, true);
    fields.setBigUint64(24, Native.address(output.buffer) + BigInt(output.byteOffset + outputOffset), true);
    fields.setUint32(32, outputLength, true);
    try {
      const status = this.mode === 1 ? library.deflate(this.stream, flush) : library.inflate(this.stream, flush);
      this.availableIn = fields.getUint32(8, true);
      this.availableOut = fields.getUint32(32, true);
      return status;
    } finally {
      // The synchronous call borrows JS buffers only for its duration.
      fields.setBigUint64(0, 0n, true);
      fields.setBigUint64(24, 0n, true);
    }
  }

  close() {
    if (!this.stream) return;
    abandoned.unregister(this);
    release(this);
    this.stream = null;
  }
}

function checksum(symbol, buffer, previous) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const update = api().u64[symbol];
  // Both zlib checksums take a uInt byte count. Keep JS arguments in int32 range.
  for (let at = 0; at < bytes.length; at += 0x7fffffff) {
    const size = Math.min(bytes.length - at, 0x7fffffff);
    previous = Number(update(BigInt(previous), bytePointer(bytes, at), size));
  }
  return previous;
}
function crc32(bytes, previous = 0) { return checksum('crc32', bytes, previous); }
function adler32(bytes) { return checksum('adler32', bytes, 1); }

// Match the portable inflater's 32 KiB borrowed chunks. A consumer can stop
// before the rest of the compressed input or its trailer has arrived.
function inflateInput(input, consume, maxBytes = 0x7fffffff) {
  const limit = Math.ceil(maxBytes);
  const output = new Uint8Array(32768);
  const context = new ZlibContext(2, {windowBits: -15});
  let length = 0, filled = 0;
  try {
    for (;;) {
      const inputSize = Math.min(input.block.length - input.offset, 0xffffffff);
      // One extra byte distinguishes an exact-size member from one over the limit.
      const space = output.length - filled;
      const remaining = limit - length;
      const capacity = remaining < space ? Math.max(1, remaining + 1) : space;
      const status = context.write(0, input.block, input.offset, inputSize, output, filled, capacity);
      const read = inputSize - context.availableIn, written = capacity - context.availableOut;
      input.offset += read;
      length += written;
      filled += written;
      if (written && length > limit) throw Error('Decoded stream exceeds output limit');
      if (filled === output.length || (status === 1 && filled)) {
        const chunk = filled === output.length ? output : output.subarray(0, filled);
        if (consume(chunk) === false) return {length, stopped: true};
        filled = 0;
      }
      if (status === 1) return {length, stopped: false};
      if (status !== 0 && status !== -5) throw Error('Invalid deflate stream');
      if (!read && !written) {
        // zlib can still emit output after consuming a block. Ask for more
        // input only after it has exhausted both the block and pending output.
        if (!inputSize && input.fill()) continue;
        throw Error('Truncated deflate stream');
      }
    }
  } finally { context.close(); }
}

// Feed each source view into one raw DEFLATE stream, retaining its dictionary
// across parts. Yielded chunks own their bytes, including the final partial one.
function* deflateChunks(parts, level) {
  const blockSize = 65536;
  let output = new Uint8Array(blockSize), filled = 0;
  const context = new ZlibContext(1, {windowBits: -15, level, memLevel: 8, strategy: 0});
  function* write(input, finish) {
    let at = 0;
    do {
      const inputSize = Math.min(input.length - at, 0x7fffffff);
      const capacity = blockSize - filled;
      const status = context.write(finish ? 4 : 0, input, at, inputSize, output, filled, capacity);
      const read = inputSize - context.availableIn, written = capacity - context.availableOut;
      at += read;
      filled += written;
      if (filled === blockSize || (status === 1 && filled)) {
        yield filled === blockSize ? output : output.subarray(0, filled);
        if (status !== 1) output = new Uint8Array(blockSize);
        filled = 0;
      }
      if (status === 1) return;
      if (status !== 0 || (!read && !written)) throw Error('Cannot compress DEFLATE stream: ' + status);
    } while (finish || at < input.length);
  }
  try {
    for (const part of parts) if (part.length) yield* write(part, false);
    yield* write(new Uint8Array(0), true);
  } finally { context.close(); }
}

function deflateParts(parts, level) { return [...deflateChunks(parts, level)]; }

export const backend = {ZlibContext, available, crc32, adler32, inflateInput, deflateParts, deflateChunks};
