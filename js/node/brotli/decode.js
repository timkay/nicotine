import { moduleFilename } from '../../module-path.js';
import { loadInternal } from '../runner/cjs.js';
import { internalBytes } from '../runner/host.js';

const directory = moduleFilename(import.meta).replace(/[^/\\]*$/, '');
let decoder;

function readDictionary() {
  const packed = internalBytes(directory + 'dictionary.zlib');
  return new Int8Array(nicotine.inflate(packed, 122784));
}

// Even on platforms shipping the fallback, a system decoder usually handles
// every call. Compile the fallback only when that library is unavailable.
export function BrotliDecode(bytes, options) {
  decoder ??= loadInternal(directory + 'decode.cjs')(readDictionary);
  return decoder(bytes, options);
}
