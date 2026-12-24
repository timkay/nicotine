import assert from 'node:assert/strict';
import { base64 } from '../js/base64.js';
import { decodeBase64, encodeBase64, encodeBase64Chunks } from '../js/command-line/lib/base64.js';
import { decodeBase64Chunks } from '../apps/busybox/applets/lib/base64-input.js';
import { Buffer as NicotineBuffer } from '../js/node/buffer.js';
import { fromBase64 } from '../js/node/data.js';

// A nonzero byte offset and lengths straddling the encoder's 48 KiB block.
const storage = Uint8Array.from({length: 49155}, (_, index) => index & 255);
for (const length of [0, 1, 2, 3, 49151, 49152, 49153]) {
  const bytes = storage.subarray(1, length + 1);
  const expected = Buffer.from(bytes).toString('base64');
  assert.equal(base64(bytes), expected);
  const url = Buffer.from(bytes).toString('base64url');
  assert.equal(base64(bytes, 'base64url'), url);
  assert.equal(NicotineBuffer.from(storage).toString('base64url', 1, length + 1), url);
  assert.deepEqual(decodeBase64(expected), bytes);
  assert.deepEqual([...encodeBase64(bytes, 0)], expected.match(/.{1,65536}/g) ?? []);
  const lines = expected.match(/.{1,7}/g) ?? [];
  assert.deepEqual([...encodeBase64(bytes, 7)], lines.map(line => line + '\n'));
}
for (const invalid of ['A', '%%==', 'A===', 'Z=g=']) assert.throws(() => decodeBase64(invalid));

// The CLI requires padding. Buffer accepts URL-safe, unpadded and noisy input.
for (const value of ['Zg', 'Zg=', 'Zg==!', 'A===', 'AA==AAAA', '-_8', 'Z\u00a0h==']) {
  assert.equal(NicotineBuffer.from(value, 'base64').toString('hex'), Buffer.from(value, 'base64').toString('hex'));
}
assert.deepEqual(fromBase64('AA=A'), Uint8Array.of(0, 0));
assert.deepEqual(fromBase64('A=+/'), Uint8Array.of(0, 15, 191));
assert.throws(() => fromBase64('Zg'), {code: 'ERR_INVALID_ARG_VALUE'});

// Read boundaries may split Unicode whitespace, quartets, or final padding.
for (const [value, hex] of [['A\u2003P8BX\nA==', '00ff015c'], ['\ufeffZm9=\u000b', '666f'],
  ['Zg===', null], ['Zg==\nAAAA', null], ['AAAAA', null], ['A\ufffdAA', null]]) {
  const input = Buffer.from(value);
  for (let cut = 0; cut <= input.length; cut++) {
    const read = () => Buffer.concat([...decodeBase64Chunks([input.subarray(0, cut), input.subarray(cut)])]
      .map(bytes => Buffer.from(bytes)));
    if (hex === null) assert.throws(read, /Invalid base64 input/);
    else assert.equal(read().toString('hex'), hex);
  }
}

// An input read can end anywhere in a three-byte group or a wrapped row.
const chunks = [storage.subarray(1, 2), storage.subarray(2, 2), storage.subarray(2, 6),
  storage.subarray(6, 12), storage.subarray(12)];
const encoded = Buffer.from(storage.subarray(1)).toString('base64');
for (const width of [0, 1, 5, 60, 76, 65536, Number.MAX_SAFE_INTEGER]) {
  const blocks = [...encodeBase64Chunks(chunks, width)];
  const rows = [];
  for (let i = 0; width && i < encoded.length; i += width) rows.push(encoded.slice(i, i + width) + '\n');
  assert.equal(blocks.join(''), width ? rows.join('') : encoded);
  assert.ok(blocks.length <= chunks.length + 2);
  assert.deepEqual([...encodeBase64Chunks([], width)], []);
}
const live = encodeBase64Chunks((function* () {
  yield Uint8Array.of(0, 1, 2);
  throw Error('Read ahead before yielding complete input');
})(), 76);
assert.deepEqual(live.next(), {value: 'AAEC', done: false});
live.return();
