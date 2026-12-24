import {backend} from '../../zlib/backend.js';
import {joinBytes} from '../../bytes.js';
import {deflate, deflateChunks, inflateInput} from './deflate.js';
import {adler32} from './adler32.js';
import {crc32} from './crc32.js';

function searchLimit(level) { return level === 1 ? 4 : level === 9 ? 256 : 64; }

const portableCodec = {
  adler32, crc32, inflateInput,
  deflateParts(parts, level) {
    const bytes = parts.length === 1 ? parts[0] : joinBytes(parts);
    return [deflate(bytes, searchLimit(level))];
  },
  deflateChunks(parts, level) { return deflateChunks(parts, searchLimit(level)); },
};

let selected;
export function deflateCodec() {
  return selected ||= backend?.available() ? backend : portableCodec;
}

// Each attempt must open fresh input and keep its output private until it
// succeeds. System zlib reports corrupt blocks generically. The portable
// reader can identify the exact block or Huffman error on that exceptional path.
export function withDeflateDiagnostics(decode) {
  const codec = deflateCodec();
  try { return decode(codec); }
  catch (error) {
    if (codec === portableCodec || error.message !== 'Invalid deflate stream') throw error;
    return decode(portableCodec);
  }
}
