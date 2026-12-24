import { base64 } from '../../base64.js';
import { groupedBytes } from './grouped-bytes.js';
export { decodeBase64 } from '../../base64-decode.js';

export function* encodeBase64(bytes, width = 76, state) {
  // 48 KiB encodes to 64 KiB and ends on a complete Base64 group.
  const blockSize = 48 * 1024;
  const columns = Number.isInteger(width) && width > 0 ? width : Infinity;
  const input = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
  // A stream retains its column between input blocks. A standalone call
  // yields complete lines, including the newline on the final short line.
  let line = '', column = state?.column ?? 0;
  for (let offset = 0; offset < input.length; offset += blockSize) {
    const block = base64(input.subarray(offset, offset + blockSize));
    if (!width) { yield block; continue; }
    let start = 0;
    while (start < block.length) {
      const end = Math.min(block.length, start + (columns - column));
      line += block.slice(start, end);
      column += end - start;
      start = end;
      if (column === columns) { yield line + '\n'; line = ''; column = 0; }
    }
  }
  if (line) yield state ? line : line + '\n';
  if (state) state.column = column;
}

export function* encodeBase64Chunks(chunks, width = 76) {
  const state = {column: 0};
  let readError;
  // Let the final group encode the bytes already read, even if input failed.
  function* input() {
    try { yield* chunks; }
    catch (error) { readError = error; }
  }
  for (const bytes of groupedBytes(input(), 3)) {
    // Keep line wrapping across reads, but write each input block together.
    yield [...encodeBase64(bytes, width, state)].join('');
  }
  if (readError) throw readError;
  if (state.column) yield '\n';
}
