import { bytesOf, textOf, bufferOf, joinBytes } from '../../bytes.js';
export { bytesOf, textOf, bufferOf, joinBytes };

export function* lines(io, path = '-', chunks = io.chunks(path)) {
  let parts = [];
  for (const buffer of chunks) {
    const bytes = new Uint8Array(buffer);
    let start = 0;
    while (start < bytes.length) {
      const end = bytes.indexOf(10, start);
      if (end < 0) {
        parts.push(bytes.slice(start));
        break;
      }
      let line;
      if (parts.length) {
        parts.push(bytes.subarray(start, end));
        line = joinBytes(parts);
        parts = [];
      } else {
        line = bytes.slice(start, end);
      }
      yield {bytes: line, terminated: true};
      start = end + 1;
    }
  }
  if (parts.length) yield {bytes: parts.length === 1 ? parts[0] : joinBytes(parts), terminated: false};
}
export function positiveInteger(value, name) {
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) < 1)
    throw Error('Invalid ' + name + ': ' + value);
  return Number(value);
}
