import { BrotliDecode } from '../../brotli/decode.js';
import { NodeError } from '../../errors.js';
import { Buffer } from '../../buffer.js';

let brotliEncoder, brotliDecoder;
function brotliLibrary(kind) {
  const names = nicotine.platform === 'windows'
    ? [`brotli${kind}.dll`] : [`libbrotli${kind}.so.1`, `libbrotli${kind}.so`];
  for (const name of names) {
    try {
      const api = Native.library(name);
      // Libraries load lazily. Probe before deciding whether to use the fallback.
      if (kind === 'dec') api.u32.BrotliDecoderVersion();
      return api;
    } catch (error) {
      if (kind === 'dec' &&
          !(error instanceof ReferenceError && error.message.startsWith('Cannot load library:')))
        throw error;
      // Try the next installed library. A loaded DLL with missing symbols is an error.
    }
  }
  if (kind === 'dec') return null;
  throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'Brotli requires the system Brotli libraries');
}

export function encodeBrotli(input) {
  const api = brotliEncoder ||= brotliLibrary('enc');
  const capacity = Number(api.u64.BrotliEncoderMaxCompressedSize(BigInt(input.length)));
  if (!Number.isSafeInteger(capacity) || capacity <= 0 || capacity > 128 * 1024 * 1024)
    throw new NodeError('ERR_BUFFER_TOO_LARGE', 'Brotli input is too large');
  const output = new ArrayBuffer(capacity), size = new BigUint64Array([BigInt(capacity)]);
  if (api.BrotliEncoderCompress(11, 22, 0, BigInt(input.length), input.buffer, size.buffer, output) !== 1)
    throw new NodeError('ERR_BROTLI_COMPRESSION_FAILED', 'Brotli compression failed');
  return Buffer.from(new Uint8Array(output, 0, Number(size[0])));
}

export function decodeBrotli(input, maximum) {
  if (brotliDecoder === undefined) brotliDecoder = brotliLibrary('dec');
  const api = brotliDecoder;
  if (api === null) {
    try {
      const output = BrotliDecode(new Int8Array(input.buffer), {maxOutputLength: maximum});
      return Buffer.from(output.buffer, output.byteOffset, output.byteLength);
    } catch (error) {
      if (error.code === 'ERR_BUFFER_TOO_LARGE') throw error;
      throw new NodeError('ERR_BROTLI_INVALID_DATA', 'Invalid or truncated Brotli data: ' + error.message);
    }
  }
  const state = api.ptr.BrotliDecoderCreateInstance(null, null, null);
  if (Native.isNull(state)) throw new NodeError('ERR_BROTLI_INVALID_DATA', 'Cannot initialize Brotli decoder');
  const availableIn = new BigUint64Array([BigInt(input.length)]);
  const nextIn = new BigUint64Array([Native.address(input.buffer)]);
  const total = new BigUint64Array(1), chunks = [];
  let used = 0;
  try {
    for (;;) {
      const capacity = Math.min(65536, maximum - used);
      if (!capacity) throw new NodeError('ERR_BUFFER_TOO_LARGE', 'Decompressed output exceeds maxOutputLength');
      const output = new ArrayBuffer(capacity), availableOut = new BigUint64Array([BigInt(capacity)]);
      const nextOut = new BigUint64Array([Native.address(output)]);
      const result = api.BrotliDecoderDecompressStream(state, availableIn.buffer, nextIn.buffer,
        availableOut.buffer, nextOut.buffer, total.buffer);
      const written = capacity - Number(availableOut[0]);
      if (written) { chunks.push(Buffer.from(new Uint8Array(output, 0, written))); used += written; }
      if (result === 1) return Buffer.concat(chunks);
      if (result !== 3) throw new NodeError('ERR_BROTLI_INVALID_DATA', 'Invalid or truncated Brotli data');
    }
  } finally { api.void.BrotliDecoderDestroyInstance(state); }
}
