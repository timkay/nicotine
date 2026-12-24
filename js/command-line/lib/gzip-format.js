import { deflateCodec } from './deflate-codec.js';
import { joinBytes } from '../../bytes.js';
import { ChunkReader } from '../../chunk-reader.js';

function gzipHeader() { return new Uint8Array([31, 139, 8, 0, 0, 0, 0, 0, 0, 255]); }

function gzipTrailer(checksum, size) {
  const trailer = new Uint8Array(8), view = new DataView(trailer.buffer);
  view.setUint32(0, checksum, true);
  view.setUint32(4, size >>> 0, true);
  return trailer;
}

// Parts are byte views in archive order. A single gzip member covers them all.
export function compressParts(parts, level = 6) {
  const codec = deflateCodec();
  const compressed = codec.deflateParts(parts, level);
  let checksum = 0, size = 0;
  for (const part of parts) {
    checksum = codec.crc32(part, checksum);
    size += part.length;
  }
  compressed.unshift(gzipHeader());
  compressed.push(gzipTrailer(checksum, size));
  return compressed;
}

export function* compressChunks(parts, level = 6) {
  const codec = deflateCodec();
  let checksum = 0, size = 0;
  function* checkedParts() {
    for (const part of parts) {
      checksum = codec.crc32(part, checksum);
      size += part.length;
      yield part;
    }
  }
  yield gzipHeader();
  yield* codec.deflateChunks(checkedParts(), level);
  yield gzipTrailer(checksum, size);
}

export function compress(bytes, level = 6) { return joinBytes(compressParts([bytes], level)); }
function required(input, size) {
  const bytes = input.read(size);
  if (!bytes) throw Error('Truncated gzip stream');
  return bytes;
}

function little16(bytes) { return bytes[0] | (bytes[1] << 8); }

function readHeader(input, crc32) {
  const header = required(input, 10);
  if (header[0] !== 31 || header[1] !== 139 || header[2] !== 8) throw Error('Not a gzip stream');
  const flags = header[3];
  if (flags & 0xe0) throw Error('Reserved gzip header flags');
  let checksum = flags & 2 ? crc32(header) : 0;
  function include(bytes) { if (flags & 2) checksum = crc32(bytes, checksum); }
  if (flags & 4) {
    const length = required(input, 2);
    include(length);
    if (!input.consume(little16(length), include)) throw Error('Truncated gzip stream');
  }
  for (const flag of [8, 16]) {
    if (!(flags & flag)) continue;
    for (;;) {
      if (!input.fill()) throw Error('Truncated gzip stream');
      const nul = input.block.indexOf(0, input.offset);
      const end = nul < 0 ? input.block.length : nul + 1;
      include(input.block.subarray(input.offset, end));
      input.offset = end;
      if (nul >= 0) break;
    }
  }
  if ((flags & 2) && (checksum & 65535) !== little16(required(input, 2)))
    throw Error('Gzip header checksum mismatch');
}

export function visitGzipInput(input, consume, maxBytes = 0x7fffffff) {
  const {inflateInput, crc32} = deflateCodec();
  let members = 0, total = 0;
  while (input.fill()) {
    if (members && input.block[input.offset] === 0) {
      // Padding is allowed only after the last member.
      const start = input.position;
      let padding = true;
      do {
        if (padding) padding = input.block.subarray(input.offset).every(byte => byte === 0);
        input.offset = input.block.length;
        if (!padding && input.position - start >= 10) throw Error('Not a gzip stream');
      } while (input.fill());
      if (!padding) throw Error('Truncated gzip stream');
      break;
    }
    readHeader(input, crc32);
    let checksum = 0;
    const member = inflateInput(input, chunk => {
      checksum = crc32(chunk, checksum);
      return consume?.(chunk);
    }, maxBytes - total);
    if (member.stopped) return;
    const trailer = required(input, 8);
    const view = new DataView(trailer.buffer, trailer.byteOffset, trailer.byteLength);
    if (view.getUint32(0, true) !== checksum) throw Error('Gzip data checksum mismatch');
    if (view.getUint32(4, true) !== (member.length >>> 0)) throw Error('Gzip length mismatch');
    total += member.length;
    members++;
  }
  if (!members) throw Error('Empty gzip stream');
  return total;
}

export function visitGzip(bytes, consume, maxBytes) {
  visitGzipInput(ChunkReader.fromBytes(bytes), consume, maxBytes);
}
export function decodedParts(input, testOnly) {
  const parts = [];
  const size = visitGzipInput(input, testOnly ? undefined : chunk => parts.push(chunk.slice()));
  return {parts, size};
}

export function decompress(bytes) {
  const {parts, size} = decodedParts(ChunkReader.fromBytes(bytes));
  return joinBytes(parts, size);
}
