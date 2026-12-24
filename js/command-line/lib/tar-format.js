import { decodeStrictUTF8 } from '../../utf8.js';

// TAR fields shared by archive commands and archive-backed module loading.
export function headerChecksum(header) {
  // TAR counts the eight checksum bytes as ASCII spaces.
  let sum = 8 * 32;
  for (let i = 0; i < 148; i++) sum += header[i];
  for (let i = 156; i < 512; i++) sum += header[i];
  return sum;
}

export function text(bytes, decode = decodeStrictUTF8) {
  const nul = bytes.indexOf(0);
  return decode(nul < 0 ? bytes : bytes.subarray(0, nul));
}

export function number(bytes, signed = false) {
  // POSIX octal fields and GNU's base-256 extension.
  if (bytes[0] & 128) {
    const negative = Boolean(bytes[0] & 64);
    if (negative && !signed) throw Error('Negative archive size is unsupported');
    let value = BigInt((bytes[0] & 127) - (negative ? 128 : 0));
    for (const byte of bytes.subarray(1)) value = (value << 8n) | BigInt(byte);
    if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER))
      throw Error('Archive field exceeds supported size');
    return Number(value);
  }
  const value = text(bytes).trim();
  if (!/^[0-7]*$/.test(value)) throw Error('Invalid archive numeric field');
  return value ? parseInt(value, 8) : 0;
}
export function parsePax(bytes, decodeName = decodeStrictUTF8) {
  const values = {};
  let offset = 0;
  while (offset < bytes.length) {
    const space = bytes.indexOf(32, offset);
    if (space < 0) throw Error('Malformed PAX header');
    // PAX records are delimited by byte counts, including any embedded NUL.
    const digits = decodeStrictUTF8(bytes.subarray(offset, space));
    if (!/^\d+$/.test(digits)) throw Error('Invalid PAX record length');
    const length = Number(digits);
    if (length <= space - offset + 1 || offset + length > bytes.length || bytes[offset + length - 1] !== 10)
      throw Error('Invalid PAX record length');
    const end = offset + length - 1;
    const separator = bytes.indexOf(61, space + 1);
    if (separator <= space + 1 || separator >= end) throw Error('Invalid PAX record');
    const key = decodeStrictUTF8(bytes.subarray(space + 1, separator));
    // PAX permits these name fields to contain bytes in the host encoding.
    const decode = key === 'path' || key === 'linkpath' || key === 'uname' || key === 'gname'
      ? decodeName : decodeStrictUTF8;
    values[key] = decode(bytes.subarray(separator + 1, end));
    offset += length;
  }
  return values;
}
