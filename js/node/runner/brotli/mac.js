import { NodeError } from '../../errors.js';
import { Buffer } from '../../buffer.js';

// Apple emits RFC 7932 Brotli at fixed quality 2. Streaming detects completion.
let appleCompression;
function appleBrotli(input, decode, maximum = 128 * 1024 * 1024) {
  const api = appleCompression ||= Native.library('/usr/lib/libcompression.dylib');
  const stream = new ArrayBuffer(40), fields = new DataView(stream);
  if (api.compression_stream_init(stream, decode ? 1 : 0, 0xb02) !== 0)
    throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'System Brotli is unavailable');
  const chunks = [];
  let used = 0;
  try {
    fields.setBigUint64(16, Native.address(input.buffer), true);
    fields.setBigUint64(24, BigInt(input.length), true);
    for (;;) {
      // One extra byte distinguishes an exactly-full result from overflow.
      const capacity = Math.min(65536, maximum - used + 1);
      const output = new ArrayBuffer(capacity);
      fields.setBigUint64(0, Native.address(output), true);
      fields.setBigUint64(8, BigInt(capacity), true);
      const before = fields.getBigUint64(24, true);
      const result = api.compression_stream_process(stream, 1);
      const written = capacity - Number(fields.getBigUint64(8, true));
      if (used + written > maximum)
        throw new NodeError('ERR_BUFFER_TOO_LARGE', decode ? 'Decompressed output exceeds maxOutputLength' : 'Brotli output is too large');
      if (written) { chunks.push(Buffer.from(new Uint8Array(output, 0, written))); used += written; }
      if (result === 1) return Buffer.concat(chunks);
      if (result !== 0 || (written === 0 && before === fields.getBigUint64(24, true)))
        throw new NodeError(decode ? 'ERR_BROTLI_INVALID_DATA' : 'ERR_BROTLI_COMPRESSION_FAILED', decode ? 'Invalid or truncated Brotli data' : 'Brotli compression failed');
    }
  } finally { api.compression_stream_destroy(stream); }
}

export function encodeBrotli(input) { return appleBrotli(input, false); }
export function decodeBrotli(input, maximum) { return appleBrotli(input, true, maximum); }
