import {fill} from './adapter.js';

// Secure bytes come exclusively from the operating system. A failed native
// request is an error, never a reason to substitute a pseudo-random generator.
export function randomBytes(length) {
  if (!Number.isInteger(length) || length < 0 || length > 16777216)
    throw RangeError('Invalid secure random byte count');
  const bytes = new Uint8Array(length);
  if (length) fill(bytes);
  return bytes;
}
