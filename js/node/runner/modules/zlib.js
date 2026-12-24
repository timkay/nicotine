import { encodeBrotli, decodeBrotli } from '../brotli/adapter.js';
import { constants, createInflate, createDeflate } from '../../zlib-stream.js';
export { constants, createInflate, createDeflate };
import { deflateCodec, withDeflateDiagnostics } from '../../../command-line/lib/deflate-codec.js';
import { ChunkReader } from '../../../chunk-reader.js';
import { compress, decompress } from '../../../command-line/lib/gzip-format.js';
import { asBytes } from '../../data.js';
import { NodeError } from '../../errors.js';
import { Buffer, kMaxLength } from '../../buffer.js';
import { register } from '../registry.js';

// All parts here have private storage. Reuse an exact-size allocation without
// exposing unused bytes in a codec work buffer or a different caller's result.
function resultBuffer(parts, size) {
  if (parts.length === 1) {
    const part = parts[0];
    if (part.length === part.buffer.byteLength && part.length <= kMaxLength)
      return Buffer.from(part.buffer);
  }
  return Buffer.concat(parts, size);
}

export function gzipSync(value) { return resultBuffer([compress(asBytes(value))]); }
export function gunzipSync(value) { return resultBuffer([decompress(asBytes(value))]); }

function callbackCodec(codec, value, options, callback) {
  if (typeof options === 'function') { callback = options; options = {}; }
  if (typeof callback !== 'function') throw new TypeError('A callback is required');
  Promise.resolve().then(() => {
    let output;
    try {
      output = codec(value, options);
      if (options?.maxOutputLength !== undefined && output.length > options.maxOutputLength)
        throw new NodeError('ERR_BUFFER_TOO_LARGE', 'Decompressed output exceeds maxOutputLength');
    } catch (error) { callback(error); return; }
    callback(null, output);
  });
}
export function gzip(value, options, callback) { return callbackCodec(gzipSync, value, options, callback); }
export function gunzip(value, options, callback) { return callbackCodec(gunzipSync, value, options, callback); }

function brotliInput(value, options) {
  if (options.params && Object.keys(options.params).length)
    throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'Brotli parameters are not supported');
  return new Uint8Array(asBytes(value));
}

export function brotliCompressSync(value, options = {}) {
  return encodeBrotli(brotliInput(value, options));
}

export function brotliDecompressSync(value, options = {}) {
  const input = brotliInput(value, options);
  const maximum = options.maxOutputLength ?? 128 * 1024 * 1024;
  if (!Number.isSafeInteger(maximum) || maximum <= 0 || maximum > 128 * 1024 * 1024)
    throw new NodeError('ERR_OUT_OF_RANGE', 'Invalid Brotli output limit');
  return decodeBrotli(input, maximum);
}

export function brotliCompress(value, options, callback) { return callbackCodec(brotliCompressSync, value, options, callback); }
export function brotliDecompress(value, options, callback) { return callbackCodec(brotliDecompressSync, value, options, callback); }
function inflateBuffer(bytes, offset) {
  try {
    return withDeflateDiagnostics(codec => {
      const input = ChunkReader.fromBytes(bytes, offset), parts = [];
      const {length} = codec.inflateInput(input, chunk => parts.push(chunk.slice()), kMaxLength);
      return {bytes: resultBuffer(parts, length), end: input.offset};
    });
  } catch (error) {
    if (error.message === 'Decoded stream exceeds output limit') {
      const range = new RangeError('size is out of range');
      range.code = 'ERR_OUT_OF_RANGE';
      throw range;
    }
    throw error;
  }
}

export function deflateRawSync(value) {
  const input = asBytes(value);
  return resultBuffer(deflateCodec().deflateParts([input], 6));
}
export function inflateRawSync(value) {
  const input = asBytes(value);
  return inflateBuffer(input, 0).bytes;
}

export function deflateSync(value) {
  const input = asBytes(value), codec = deflateCodec();
  const parts = codec.deflateParts([input], 6);
  const trailer = new Uint8Array(4);
  new DataView(trailer.buffer).setUint32(0, codec.adler32(input));
  return Buffer.concat([Uint8Array.of(0x78, 0x9c), ...parts, trailer]);
}

export function inflateSync(value) {
  const input = asBytes(value);
  if (input.length < 6 || ((input[0] * 256 + input[1]) % 31) !== 0 || (input[0] & 15) !== 8)
    throw new NodeError('Z_DATA_ERROR', 'invalid zlib header');
  const decoded = inflateBuffer(input, 2);
  if (decoded.end + 4 > input.length) throw new NodeError('Z_DATA_ERROR', 'truncated zlib trailer');
  const checksum = new DataView(input.buffer, input.byteOffset + decoded.end, 4).getUint32(0);
  if (checksum !== deflateCodec().adler32(decoded.bytes)) throw new NodeError('Z_DATA_ERROR', 'zlib checksum mismatch');
  return decoded.bytes;
}

const api = {constants, createInflate, createDeflate, gzip, gunzip, gzipSync, gunzipSync,
  brotliCompress, brotliDecompress, brotliCompressSync, brotliDecompressSync,
  deflateSync, inflateSync, deflateRawSync, inflateRawSync};
export default api;
register('zlib', api);
