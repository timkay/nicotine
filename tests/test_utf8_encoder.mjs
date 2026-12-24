import assert from 'node:assert/strict';
import {encodeUTF8, utf8ByteLength} from '../js/utf8.js';
for (const value of ['', 'GET / HTTP/1.1\r\n', 'café', '中文', '😀', '\ud800', '\udfff', 'a\ud800b', '\ud800\ud800\udfff',
  'abc'.repeat(24000), 'é😀\ud800'.repeat(12000), 'a\0b😀'.repeat(16000)]) {
  assert.deepEqual(encodeUTF8(value), new Uint8Array(Buffer.from(value)));
  assert.equal(utf8ByteLength(value), Buffer.byteLength(value));
}
console.log('UTF-8 encoding matches Node Buffer without a TextEncoder global');
