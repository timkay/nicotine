import { decodeByteString, decodeStrictUTF8, decodeUTF8, encodeUTF8 } from '../js/utf8.js';
import { textOf } from '../js/bytes.js';

function equal(actual, expected) {
  if (actual !== expected) throw Error('UTF-8 decode mismatch');
}

function rejects(bytes) {
  let failure;
  try { decodeStrictUTF8(bytes); } catch (error) { failure = error; }
  if (!(failure instanceof URIError) || failure.message !== 'Invalid UTF-8')
    throw Error('Expected the strict UTF-8 error');
}

// Percent escapes in source text stay literal. NUL, BOM and supplementary
// code points survive in a view whose edges cut through the backing buffer.
const source = '%41%u1234%😀\0\ufeff東京'.repeat(1600);
const encoded = encodeUTF8(source);
const padded = new Uint8Array(encoded.length + 2).fill(255);
padded.set(encoded, 1);
const view = padded.subarray(1, -1);
equal(decodeStrictUTF8(view), source);
equal(decodeUTF8(view), source);
equal(textOf(view), source);

// A late malformed sequence makes byte-oriented filters return the original
// bytes for the entire input. The forgiving Unicode decoder repairs just it.
const damaged = new Uint8Array(encoded.length + 2);
damaged.set(encoded);
damaged.set([0xe2, 0x82], encoded.length);
equal(decodeUTF8(damaged), source + '\ufffd');
rejects(damaged);
const original = textOf(damaged);
equal(original.length, damaged.length);
for (let i = 0; i < damaged.length; i++) equal(original.charCodeAt(i), damaged[i]);

// Byte comparisons have a different contract from text decoding. Every byte,
// even a valid multibyte sequence or an embedded NUL, occupies one code unit.
const byteView = new Uint8Array(17021).map((_, index) => index & 255).subarray(3, -2);
const byteString = decodeByteString(byteView);
equal(byteString.length, byteView.length);
for (let index = 0; index < byteView.length; index++) equal(byteString.charCodeAt(index), byteView[index]);

// A run of ASCII spans a full native chunk before a NUL or high byte forces
// byte-by-byte output. Ignore any bytes outside the supplied view.
const asciiView = new Uint8Array(65542).fill(65).subarray(2, -3);
for (const byte of [0, 127, 128, 255]) {
  asciiView[32768] = byte;
  equal(decodeByteString(asciiView), 'A'.repeat(32768) + String.fromCharCode(byte) + 'A'.repeat(32768));
}
equal(decodeByteString(Array(9000).fill(255)), '\u00ff'.repeat(9000));

// A literal replacement character is valid. UTF-8 encodings of UTF-16
// surrogates are invalid, including two that could form a JS surrogate pair.
const edge = 'x'.repeat(8191);
const literal = edge + '\ufffd😀한';
equal(decodeStrictUTF8(encodeUTF8(literal).buffer), literal);
for (const [tail, repaired] of [
  [[0x80, 0x80, 0x80], '\ufffd'.repeat(3)],
  [[0xed, 0xa0, 0x80], '\ufffd'.repeat(3)],
  [[0xed, 0xa0, 0x80, 0xed, 0xb0, 0x80], '\ufffd'.repeat(6)],
  [[0xf0, 0x90, 0x80], '\ufffd'],
]) {
  const bytes = new Uint8Array(1 + edge.length + tail.length + 1).fill(120);
  bytes.set(tail, 1 + edge.length);
  const input = bytes.subarray(1, -1);
  equal(decodeUTF8(input), edge + repaired);
  rejects(input);
}
