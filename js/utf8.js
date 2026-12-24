const stringLibraries = {
  linux: 'libc.so.6', windows: 'msvcrt.dll', android: 'libc.so',
  macos: '/usr/lib/libSystem.B.dylib', ios: '/usr/lib/libSystem.B.dylib',
};
let stringLibrary;

function nativeStrings() {
  if (globalThis.Native?.pointerSize !== 8 || typeof Native.library !== 'function') return;
  const library = stringLibraries[globalThis.nicotine?.platform];
  if (typeof library === 'string') return stringLibrary ??= Native.library(library);
}

export function utf8ByteLength(text) {
  let length = text.length;
  // Start with one byte per UTF-16 unit. A three-byte BMP character needs
  // two more, including a lone surrogate encoded as U+FFFD. Two-byte
  // characters and surrogate pairs each need one more byte per unit.
  const multibyte = /([\u0800-\uffff]+)|[\u0080-\u07ff\u{10000}-\u{10ffff}]+/gu;
  let match;
  while ((match = multibyte.exec(text))) length += match[0].length * (match[1] ? 2 : 1);
  return length;
}

// Keep this module usable without Nicotine or a browser/runner TextEncoder.
export function encodeUTF8(text) {
  const value = String(text);
  // The bridge already converts string arguments to UTF-8. For longer strings
  // copy that representation into the result. strlen needs a NUL-free input,
  // and these size_t bindings are for 64-bit hosts.
  if (value.length >= 64 && !value.includes('\0')) {
    const strings = nativeStrings();
    if (strings) {
      const wellFormed = value.toWellFormed();
      const length = strings.u64.strlen(wellFormed);
      const bytes = new Uint8Array(Number(length));
      strings.void.memcpy(bytes.buffer, wellFormed, length);
      return bytes;
    }
  }
  // ASCII is common for JSON and source. Three bytes per UTF-16 unit also
  // accommodate all other input, including four bytes for a surrogate pair.
  const ascii = !/[^\x00-\x7f]/.test(value);
  const bytes = new Uint8Array(ascii ? value.length : value.length * 3);
  const used = writeUTF8(value, bytes);
  return used === bytes.length ? bytes : bytes.slice(0, used);
}

// Write complete characters into the supplied view, including U+FFFD for an
// unpaired surrogate. Check capacity before writing any part of a character.
export function writeUTF8(value, bytes) {
  const capacity = bytes.length, length = value.length;
  let used = 0;
  for (let index = 0; index < length && used < capacity; index++) {
    let point = value.codePointAt(index);
    if (point < 0x80) {
      bytes[used++] = point;
      continue;
    }
    if (point < 0x800) {
      if (capacity - used < 2) break;
      bytes[used++] = 0xc0 | point >> 6;
    } else {
      if (point >= 0xd800 && point <= 0xdfff) point = 0xfffd;
      if (point > 0xffff) {
        if (capacity - used < 4) break;
        index++;
        bytes[used++] = 0xf0 | point >> 18;
        bytes[used++] = 0x80 | point >> 12 & 63;
      } else {
        if (capacity - used < 3) break;
        bytes[used++] = 0xe0 | point >> 12;
      }
      bytes[used++] = 0x80 | point >> 6 & 63;
    }
    bytes[used++] = 0x80 | point & 63;
  }
  return used;
}

// All bytes in this run have the high bit set. An ASCII byte always terminates
// a UTF-8 sequence, including a malformed one.
function decodeMultibyteRun(bytes, start, end, escapeInvalid) {
  let text = '';
  for (let index = start; index < end;) {
    const begin = index;
    const lead = bytes[index++];
    const count = lead >= 0xc2 && lead <= 0xdf ? 1 : lead >= 0xe0 && lead <= 0xef ? 2 : lead >= 0xf0 && lead <= 0xf4 ? 3 : 0;
    let value = lead & (0x7f >> count + 1), valid = count > 0;
    for (let part = 0; part < count; part++) {
      const byte = bytes[index];
      const lower = part === 0 && lead === 0xe0 ? 0xa0 : part === 0 && lead === 0xf0 ? 0x90 : 0x80;
      const upper = part === 0 && lead === 0xed ? 0x9f : part === 0 && lead === 0xf4 ? 0x8f : 0xbf;
      if (byte === undefined || byte < lower || byte > upper) { valid = false; break; }
      value = value * 64 + (byte & 63); index++;
    }
    if (valid) text += String.fromCodePoint(value);
    else if (escapeInvalid) {
      for (let offset = begin; offset < index; offset++) text += String.fromCharCode(0xdc00 | bytes[offset]);
    } else text += '\ufffd';
  }
  return text;
}

// Limit temporary strings to one chunk, keeping complete UTF-8 sequences together.
function decode(input, mode) {
  const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : input;
  const length = bytes.length;
  const strings = length >= 512 && bytes instanceof Uint8Array && nativeStrings();
  const scratch = strings && new Uint8Array(Math.min(length, 8192 + 3) + 1);
  let text = '';
  for (let start = 0; start < length;) {
    let end = Math.min(start + 8192, length);
    // Include up to three continuation bytes to finish any sequence at the cut.
    for (let extra = 0; extra < 3 && end < length && (bytes[end] & 0xc0) === 0x80; extra++) end++;
    const chunk = bytes.subarray ? bytes.subarray(start, end) : Array.prototype.slice.call(bytes, start, end);
    if (strings) {
      const count = end - start;
      scratch.set(chunk);
      scratch[count] = 0;
      // strstr(s, "") returns s. The bridge converts that terminated buffer to
      // a JS string. Accept it only if it re-encodes to the exact input bytes.
      const candidate = strings.str.strstr(scratch.buffer, '');
      const size = BigInt(count);
      if (candidate.isWellFormed() && strings.u64.strlen(candidate) === size &&
          strings.memcmp(scratch.buffer, candidate, size) === 0) {
        text += candidate;
        start = end;
        continue;
      }
    }
    const raw = String.fromCharCode.apply(null, chunk);
    try {
      // escape maps each high byte to %XX. The engine can then decode the
      // whole chunk in one call, including literal percent signs and NUL.
      text += /[\x80-\xff]/.test(raw) ? decodeURIComponent(escape(raw)) : raw;
    } catch (error) {
      if (!(error instanceof URIError)) throw error;
      if (mode === 'strict') throw new URIError('Invalid UTF-8');
      // Keep valid text around each malformed subsequence.
      text += raw.replace(/[\x80-\xff]+/g, (run, offset) =>
        decodeMultibyteRun(bytes, start + offset, start + offset + run.length, mode === 'escape'));
    }
    start = end;
  }
  return text;
}

export function decodeUTF8(input) {
  return decode(input, 'replace');
}

export function decodeStrictUTF8(input) {
  return decode(input, 'strict');
}

export function decodeUTF8WithEscapedBytes(input) {
  return decode(input, 'escape');
}

let asciiAlphabet;

// Preserve every byte as one code unit, including NUL and invalid UTF-8.
export function decodeByteString(input) {
  const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : input;
  if (bytes.length < 512) return String.fromCharCode.apply(null, bytes);
  const strings = bytes instanceof Uint8Array && nativeStrings();
  let text = '';
  let start = 0;
  if (strings) {
    asciiAlphabet ??= String.fromCharCode(...Array.from({length: 127}, (_, i) => i + 1));
    const scratch = new Uint8Array(Math.min(bytes.length, 32768) + 1);
    for (; start < bytes.length; start += 32768) {
      const chunk = bytes.subarray(start, start + 32768);
      scratch.set(chunk);
      scratch[chunk.length] = 0;
      // strspn counts the nonzero ASCII prefix. Only a full match can pass
      // through the bridge as a C string without losing or changing a byte.
      if (strings.u64.strspn(scratch.buffer, asciiAlphabet) !== BigInt(chunk.length)) break;
      text += strings.str.strstr(scratch.buffer, '');
    }
  }
  for (; start < bytes.length; start += 8192) {
    const chunk = bytes.subarray ? bytes.subarray(start, start + 8192) : Array.prototype.slice.call(bytes, start, start + 8192);
    text += String.fromCharCode.apply(null, chunk);
  }
  return text;
}
