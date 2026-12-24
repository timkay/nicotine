import { copyMatch } from './copy-match.js';
import { ChunkReader } from '../../chunk-reader.js';

// RFC 1951 bitstream implementation: stored, fixed, and dynamic blocks on input;
// fixed Huffman codes plus a bounded LZ77 search on output. No native codec.
const lengthBase = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const lengthExtra = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const distanceBase = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const distanceExtra = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

class Output {
  constructor() { this.bytes = new Uint8Array(65536); this.length = 0; }
  reserve(count) {
    if (this.length + count <= this.bytes.length) return;
    const capacity = Math.max(this.bytes.length * 2, this.length + count);
    if (capacity > 0x7fffffff) throw Error('Decoded member exceeds the 2 GiB buffer limit');
    const grown = new Uint8Array(capacity);
    grown.set(this.bytes.subarray(0, this.length));
    this.bytes = grown;
  }
  push(byte) { this.reserve(1); this.bytes[this.length++] = byte; }
  append(bytes) {
    this.reserve(bytes.length);
    this.bytes.set(bytes, this.length);
    this.length += bytes.length;
  }
  copy(distance, count) {
    if (distance < 1 || distance > this.length) throw Error('Invalid deflate back-reference');
    this.reserve(count);
    copyMatch(this.bytes, this.length, distance, count);
    this.length += count;
  }
  result() { return this.bytes.slice(0, this.length); }
}
class Reader {
  constructor(input) {
    this.input = input;
    this.bytes = input.block;
    this.position = input.offset;
    this.value = this.available = 0;
  }
  refill() {
    this.input.offset = this.position;
    if (!this.input.fill()) return false;
    this.bytes = this.input.block;
    this.position = this.input.offset;
    return true;
  }
  bits(count) {
    while (this.available < count) {
      if (this.position >= this.bytes.length && !this.refill()) throw Error('Truncated deflate stream');
      this.value |= this.bytes[this.position++] << this.available;
      this.available += 8;
    }
    const value = this.value & ((1 << count) - 1);
    this.value >>>= count;
    this.available -= count;
    return value;
  }
  peekByte() {
    // Inspect without advancing past the last symbol or into a following member.
    const next = this.bytes[this.position] ?? this.peekNextBlock();
    return (this.value | (next << this.available)) & 255;
  }
  peekNextBlock() { return this.available < 8 && this.refill() ? this.bytes[this.position] : 0; }
  align() { this.value = 0; this.available = 0; }
}
function reversed(code, length) {
  let result = 0;
  for (let index = 0; index < length; index++) { result = (result << 1) | (code & 1); code >>>= 1; }
  return result;
}
function huffman(lengths, kind = 'symbols') {
  const counts = new Uint16Array(16), next = new Uint16Array(16);
  for (const length of lengths) {
    if (length > 15) throw Error('Invalid Huffman code length');
    if (length) counts[length]++;
  }
  let available = 1, code = 0;
  for (let length = 1; length <= 15; length++) {
    available = available * 2 - counts[length];
    if (available < 0) throw Error('Oversubscribed Huffman tree');
    code = (code + counts[length - 1]) << 1;
    next[length] = code;
  }
  const active = counts.reduce((sum, count) => sum + count, 0);
  if (available > 0 && !(kind === 'distance' && active === 0) &&
      !(kind !== 'lengths' && active === 1 && counts[1] === 1)) throw Error('Incomplete Huffman tree');
  const firstByte = new Int16Array(256).fill(-1);
  const longCodes = new Map();
  const codes = lengths.map((length, symbol) => {
    if (!length) return 0;
    const code = reversed(next[length]++, length);
    if (length <= 8) {
      // Any byte with these low bits begins with the same code.
      for (let byte = code; byte < 256; byte += 1 << length) firstByte[byte] = symbol;
    } else {
      // A leading 1 preserves the length when two codes have the same low bits.
      longCodes.set((1 << length) | code, symbol);
    }
    return code;
  });
  return {lengths, codes, firstByte, longCodes};
}
function symbol(reader, tree) {
  const short = tree.firstByte[reader.peekByte()];
  if (short >= 0) {
    reader.bits(tree.lengths[short]);
    return short;
  }
  let code = reader.bits(8);
  for (let length = 9; length <= 15; length++) {
    code |= reader.bits(1) << (length - 1);
    const value = tree.longCodes.get((1 << length) | code);
    if (value !== undefined) return value;
  }
  throw Error('Invalid Huffman symbol');
}
const fixedLiteral = huffman(Array.from({length: 288}, (_, symbol) => symbol < 144 ? 8 : symbol < 256 ? 9 : symbol < 280 ? 7 : 8));
const fixedDistance = huffman(Array(32).fill(5));
function dynamicTrees(reader) {
  const literals = reader.bits(5) + 257, distances = reader.bits(5) + 1, count = reader.bits(4) + 4;
  if (literals > 286) throw Error('Invalid literal alphabet size');
  // The code-length alphabet uses this prescribed permutation.
  const permutation = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
  const lengths = Array(19).fill(0);
  for (let index = 0; index < count; index++) lengths[permutation[index]] = reader.bits(3);
  const tree = huffman(lengths, 'lengths'), values = [];
  while (values.length < literals + distances) {
    const value = symbol(reader, tree);
    if (value < 16) values.push(value);
    else {
      if (value === 16 && !values.length) throw Error('Missing repeated code length');
      const repeat = value === 16 ? reader.bits(2) + 3 : value === 17 ? reader.bits(3) + 3 : reader.bits(7) + 11;
      const previous = value === 16 ? values.at(-1) : 0;
      if (values.length + repeat > literals + distances) throw Error('Too many code lengths');
      for (let index = 0; index < repeat; index++) values.push(previous);
    }
  }
  if (!values[256]) throw Error('Missing end-of-block code');
  return [huffman(values.slice(0, literals)), huffman(values.slice(literals), 'distance')];
}
function decode(input, output) {
  const reader = new Reader(input);
  let final;
  do {
    final = reader.bits(1);
    const type = reader.bits(2);
    if (type === 0) {
      reader.align();
      const length = reader.bits(16), inverse = reader.bits(16);
      if ((length ^ inverse) !== 65535) throw Error('Invalid stored block length');
      // Stored blocks are byte-aligned. Deliver the available prefix first
      // because a range reader can finish before a truncated suffix.
      input.offset = reader.position;
      if (!input.consume(length, part => output.append(part))) throw Error('Truncated deflate stream');
      reader.bytes = input.block;
      reader.position = input.offset;
    } else if (type === 1 || type === 2) {
      const [literals, distances] = type === 1 ? [fixedLiteral, fixedDistance] : dynamicTrees(reader);
      for (;;) {
        const value = symbol(reader, literals);
        if (value < 256) output.push(value);
        else if (value === 256) break;
        else {
          if (value > 285) throw Error('Invalid match length');
          const index = value - 257, length = lengthBase[index] + reader.bits(lengthExtra[index]);
          const distance = symbol(reader, distances);
          if (distance > 29) throw Error('Invalid match distance');
          output.copy(distanceBase[distance] + reader.bits(distanceExtra[distance]), length);
        }
      }
    } else throw Error('Reserved deflate block type');
  } while (!final);
  input.offset = reader.position;
  return output.result();
}

export function inflate(bytes, offset = 0) {
  const input = ChunkReader.fromBytes(bytes, offset);
  return {bytes: decode(input, new Output()), end: input.offset};
}

// A single 32 KiB history window also serves as the output chunk. Consumers
// must copy anything they retain. Returning false stops a range read early.
export function inflateChunks(bytes, offset, consume, maxBytes = 0x7fffffff) {
  const input = ChunkReader.fromBytes(bytes, offset);
  const result = inflateInput(input, consume, maxBytes);
  if (!result.stopped) result.end = input.offset;
  return result;
}

export function inflateInput(input, consume, maxBytes = 0x7fffffff) {
  const stopped = {};
  const limit = Math.ceil(maxBytes);
  const output = {
    bytes: new Uint8Array(32768), length: 0,
    push(byte) {
      if (this.length >= limit) throw Error('Decoded stream exceeds output limit');
      this.bytes[this.length++ & 32767] = byte;
      if (!(this.length & 32767) && consume(this.bytes) === false) throw stopped;
    },
    append(bytes) {
      let offset = 0;
      while (offset < bytes.length) {
        const start = this.length & 32767;
        const count = Math.min(bytes.length - offset, 32768 - start);
        if (this.length + count > limit) throw Error('Decoded stream exceeds output limit');
        this.bytes.set(bytes.subarray(offset, offset + count), start);
        this.length += count;
        offset += count;
        if (start + count === 32768 && consume(this.bytes) === false) throw stopped;
      }
    },
    copy(distance, count) {
      if (distance < 1 || distance > Math.min(this.length, 32768)) throw Error('Invalid deflate back-reference');
      while (count) {
        const start = this.length & 32767;
        const span = Math.min(count, 32768 - start);
        if (this.length + span > limit) throw Error('Decoded stream exceeds output limit');
        copyMatch(this.bytes, start, distance, span);
        this.length += span;
        count -= span;
        if (start + span === 32768 && consume(this.bytes) === false) throw stopped;
      }
    },
    result() {
      const remaining = this.length & 32767;
      if (remaining && consume(this.bytes.subarray(0, remaining)) === false) throw stopped;
    },
  };
  try { decode(input, output); return {length: output.length, stopped: false}; }
  catch (error) { if (error !== stopped) throw error; return {length: output.length, stopped: true}; }
}

function bitWriter() {
  const output = new Output();
  let pending = 0, available = 0;
  return {
    writeBits(value, count) {
      pending |= value << available;
      available += count;
      while (available >= 8) { output.push(pending & 255); pending >>>= 8; available -= 8; }
    },
    takeBytes() {
      const bytes = output.result();
      output.length = 0;
      return bytes;
    },
    finish() {
      if (available) output.push(pending & 255);
      return output.result();
    },
  };
}

function writeFixedBlock(bytes, searchLimit, writeBits, final, start = 0) {
  const writeSymbol = (tree, symbol) => writeBits(tree.codes[symbol], tree.lengths[symbol]);
  writeBits(final ? 3 : 2, 3); // BFINAL followed by the fixed Huffman block type.
  const heads = new Int32Array(65536).fill(-1), previous = new Int32Array(32768).fill(-1);
  const key = at => ((bytes[at] * 251 + bytes[at + 1]) * 251 + bytes[at + 2]) & 65535;
  const remember = at => {
    if (at + 2 >= bytes.length) return;
    const hash = key(at);
    previous[at & 32767] = heads[hash];
    heads[hash] = at;
  };
  // The prefix is already in the stream. Index it without encoding it again.
  for (let at = 0; at < start; at++) remember(at);
  let position = start;
  while (position < bytes.length) {
    let bestLength = 0, bestDistance = 0;
    if (position + 2 < bytes.length) {
      let candidate = heads[key(position)], attempts = searchLimit;
      const limit = Math.min(258, bytes.length - position);
      while (candidate >= 0 && position - candidate <= 32768 && attempts-- > 0) {
        let length = 0;
        // A mismatch at the current best length rules out a longer match.
        if (!bestLength || bytes[candidate + bestLength] === bytes[position + bestLength]) {
          while (length < limit && bytes[candidate + length] === bytes[position + length]) length++;
        }
        if (length > bestLength && length >= 3) { bestLength = length; bestDistance = position - candidate; }
        if (bestLength === limit) break;
        const next = previous[candidate & 32767];
        if (next >= candidate) break; // Ring slot was reused after a full window.
        candidate = next;
      }
    }
    if (bestLength >= 3) {
      let lengthIndex = 0, distanceIndex = 0;
      while (lengthIndex < lengthBase.length - 1 && lengthBase[lengthIndex + 1] <= bestLength) lengthIndex++;
      while (distanceIndex < distanceBase.length - 1 && distanceBase[distanceIndex + 1] <= bestDistance) distanceIndex++;
      writeSymbol(fixedLiteral, lengthIndex + 257);
      writeBits(bestLength - lengthBase[lengthIndex], lengthExtra[lengthIndex]);
      writeSymbol(fixedDistance, distanceIndex);
      writeBits(bestDistance - distanceBase[distanceIndex], distanceExtra[distanceIndex]);
      if (bestDistance === 1 && bestLength >= 6) {
        // Within a one-byte run, every triple has the same hash and links to
        // its immediate predecessor. The last two triples can extend past the run.
        const tail = position + bestLength - 2;
        for (let at = position; at < tail; at++) previous[at & 32767] = at - 1;
        heads[key(position)] = tail - 1;
        remember(tail);
        remember(tail + 1);
      } else {
        for (let index = 0; index < bestLength; index++) remember(position + index);
      }
      position += bestLength;
    } else { writeSymbol(fixedLiteral, bytes[position]); remember(position); position++; }
  }
  writeSymbol(fixedLiteral, 256);
}

export function deflate(bytes, searchLimit = 64) {
  const writer = bitWriter();
  writeFixedBlock(bytes, searchLimit, writer.writeBits, true);
  return writer.finish();
}

// Bound the portable encoder's input window while keeping a single bitstream.
export function* deflateChunks(parts, searchLimit = 64) {
  const writer = bitWriter();
  const blockSize = 65536, windowSize = 32768;
  const block = new Uint8Array(blockSize + windowSize);
  let history = 0, filled = 0;
  for (const part of parts) {
    for (let offset = 0; offset < part.length;) {
      if (filled === blockSize) {
        const end = history + filled;
        writeFixedBlock(block.subarray(0, end), searchLimit, writer.writeBits, false, history);
        yield writer.takeBytes();
        block.copyWithin(0, end - windowSize, end);
        history = windowSize;
        filled = 0;
      }
      const count = Math.min(blockSize - filled, part.length - offset);
      block.set(part.subarray(offset, offset + count), history + filled);
      filled += count;
      offset += count;
    }
  }
  writeFixedBlock(block.subarray(0, history + filled), searchLimit, writer.writeBits, true, history);
  yield writer.finish();
}
