// The producer gives up ownership of each ArrayBuffer. A single block can be
// returned as-is. For longer streams, grow the result by a quarter at a time.
function grow(buffer, end) {
  const reserve = buffer.byteLength + Math.ceil(buffer.byteLength / 4);
  if (reserve <= end) return buffer.transfer(end);
  try { return buffer.transfer(reserve); }
  catch {
    // The input can still fit when the optional spare capacity exceeds the
    // engine's buffer limit or the available memory.
    return buffer.transfer(end);
  }
}

export function collectBytes(chunks) {
  let result;
  let length = 0;
  for (const chunk of chunks) {
    if (!result) {
      result = chunk;
      length = chunk.byteLength;
      continue;
    }
    const end = length + chunk.byteLength;
    if (end > result.byteLength) result = grow(result, end);
    new Uint8Array(result, length, chunk.byteLength).set(new Uint8Array(chunk));
    length = end;
  }
  if (!result) return new ArrayBuffer(0);
  return result.byteLength === length ? result : result.transfer(length);
}
