// Inspect the authenticated records of a Linux full-app update as data.
// The expanded stream can be much larger than the files the updater needs.
import {ChunkReader} from '../../../chunk-reader.js';
import {decodeStrictUTF8} from '../../../utf8.js';
import {toHex} from '../../../hex.js';
import {SHA256} from '../../../sha2/stream.js';
import {backend} from '../../../zlib/posix.js';
import {MAX_BUNDLE, MAX_FULL_APP} from '../policy.js';

const DIRECTORY = '@nicotine/bundle.json';
const MAX_RECORDS = 32768;
const MAX_NAME_CHARACTERS = 2 * 1048576;

function* inflateRecords(input, expanded, digest) {
  const stream = new backend.ZlibContext(2, {windowBits:15});
  const buffer = new Uint8Array(65536);
  let offset = 0, size = 0;
  try {
    for (;;) {
      // One spare byte detects a stream that expands beyond its signed length.
      const capacity = Math.min(buffer.length, expanded - size + 1);
      const remaining = input.length - offset;
      const status = stream.write(0, input, offset, remaining, buffer, 0, capacity);
      const consumed = remaining - stream.availableIn;
      const produced = capacity - stream.availableOut;
      offset += consumed;
      size += produced;
      if (size > expanded) throw Error('Bundle exceeds signed expanded size');
      if (produced) {
        const part = buffer.subarray(0, produced);
        digest.update(part);
        yield part;
      }
      if (status === 1) {
        if (offset !== input.length || size !== expanded) throw Error('Invalid bundle stream length');
        return;
      }
      if ((status !== 0 && status !== -5) || (!consumed && !produced)) throw Error('Invalid bundle zlib stream');
    }
  } finally { stream.close(); }
}

function safeRecordName(name) {
  return typeof name === 'string' && name.length > 0 && !/[\\:\0]/.test(name) &&
    !name.startsWith('/') && !name.endsWith('/') && !name.includes('//') && !/(^|\/)\.{1,2}(\/|$)/.test(name);
}

function readRecords(input, expanded, expectedDigest, wanted) {
  const digest = new SHA256();
  const chunks = inflateRecords(input, expanded, digest);
  const reader = new ChunkReader(chunks);
  const names = new Set(), records = new Map();
  let used = 0, retained = 0, nameCharacters = 0;
  try {
    while (used < expanded) {
      const header = reader.read(8);
      if (!header) throw Error('Truncated bundle record');
      const view = new DataView(header.buffer, header.byteOffset, 8);
      const length = view.getUint32(0, true), metadataLength = view.getUint32(4, true);
      if (!metadataLength || metadataLength > MAX_BUNDLE || metadataLength > length || length > expanded - used - 8)
        throw Error('Invalid bundle record length');
      const metadata = reader.read(metadataLength);
      if (!metadata) throw Error('Truncated bundle metadata');
      const {name, kind, sha256} = JSON.parse(decodeStrictUTF8(metadata));
      if (!safeRecordName(name) || names.has(name)) throw Error('Invalid or duplicate bundle record name');
      nameCharacters += name.length;
      if (names.size >= MAX_RECORDS || nameCharacters > MAX_NAME_CHARACTERS) throw Error('Bundle record index exceeds limit');
      // A full update includes the runtime that will execute its bootstrap.
      const bootstrap = /^@nicotine\/bootstrap\.[a-z0-9]+$/.test(name);
      if (!names.size && (!bootstrap || kind !== 'bootstrap')) throw Error('Invalid first bundle record');
      if (names.size && (bootstrap || kind === 'bootstrap')) throw Error('Unexpected bootstrap record');
      if ((name === DIRECTORY && kind !== 'manifest') || !/^[0-9a-f]{64}$/.test(sha256)) throw Error('Invalid bundle record metadata');
      names.add(name);
      const size = length - metadataLength;
      const keep = name === DIRECTORY || wanted.has(name);
      if (keep) {
        retained += size;
        if (retained > MAX_BUNDLE) throw Error('Requested bundle records exceed size limit');
      }
      const record = keep ? new Uint8Array(size) : null;
      const hash = new SHA256();
      let written = 0;
      try {
        if (!reader.consume(size, part => {
          hash.update(part);
          if (record) { record.set(part, written); written += part.length; }
        })) throw Error('Truncated bundle record');
        if (hash.digest() !== sha256) throw Error('Bundle record digest mismatch');
      } finally { hash.close(); }
      if (record) records.set(name, record);
      used += length + 8;
    }
    if (!chunks.next().done || digest.digest() !== expectedDigest) throw Error('Expanded bundle digest mismatch');
    const source = records.get(DIRECTORY);
    const manifest = source && JSON.parse(decodeStrictUTF8(source));
    if (manifest?.format !== 5 || !names.has(manifest.entry)) throw Error('Invalid format-5 bundle entry');
    return {manifest, records};
  } finally { chunks.return(); digest.close(); }
}

export function readSignedLinuxBundle(executable) {
  const end = executable.byteLength - 56;
  if (end < 72 || executable.byteLength > MAX_FULL_APP ||
      decodeStrictUTF8(new Uint8Array(executable, end + 48)) !== 'NICOPK05') throw Error('Invalid full-app bundle footer');
  const footer = new DataView(executable, end);
  const stored = Number(footer.getBigUint64(0, true)), expanded = Number(footer.getBigUint64(8, true));
  if (!stored || stored > end - 72 || !expanded || expanded > MAX_FULL_APP || expanded > 1032 * stored)
    throw Error('Invalid full-app bundle size');
  if (!nicotine.verifyBundle(executable)) throw Error('Full-app bundle signature verification failed');
  const input = new Uint8Array(executable, end - stored, stored);
  const expected = toHex(new Uint8Array(executable, end + 16, 32));
  const {manifest} = readRecords(input, expanded, expected, new Set());
  return {
    manifest, runtimeBytes:end - stored - 72,
    readFiles(names) { return readRecords(input, expanded, expected, new Set(names)).records; },
  };
}
