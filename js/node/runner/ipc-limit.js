export const MAX_MESSAGE = 16 * 1024 * 1024;

// Count the current record only. POSIX limits wire bytes and Windows also
// bounds decoded text across consecutive libuv frames.
export function exceedsMessageLimit(pending, chunk, delimiter) {
  if (pending + chunk.length <= MAX_MESSAGE) return false;
  const first = chunk.indexOf(delimiter);
  return first < 0 || pending + first + 1 > MAX_MESSAGE;
}
