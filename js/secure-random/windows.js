export function fill(bytes) {
  const bcrypt = Native.library('bcrypt.dll');
  if (bcrypt.BCryptGenRandom(null, bytes.buffer, bytes.length, 2))
    throw Error('Cannot obtain operating-system randomness');
}
