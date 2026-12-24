import { File } from './file.js';
import { utf8 } from './text.js';
import { MAX_FULL_APP } from './updates/policy.js';

// Read bounded package records as data. Never execute another app's bootstrap.
export function bundleIdentity(path) {
  if (/\.[cm]?js$/i.test(path)) {
    return JSON.parse(File.open(path.replace(/[^/\\]+$/, 'resource.json')).text());
  }
  const directory = bundleDirectory(path);
  return directory?.components?.[directory.entry?.replace(/[^/]+$/, 'resource.json')] || null;
}

export function bundleDirectory(path) {
  return readBundleRecord(path, '@nicotine/bundle.json', true);
}

export function bundleDirectoryBytes(bytes) {
  return readBundleRecordBytes(bytes, '@nicotine/bundle.json', true);
}

export function bundleFile(path, name) {
  return readBundleRecord(path, name, false);
}

export function bundleFileBytes(bytes, name) {
  return readBundleRecordBytes(bytes, name, false);
}

function readBundleRecord(path, name, json) {
  return readBundleRecordBytes(File.open(path).bytes(MAX_FULL_APP), name, json);
}

function readBundleRecordBytes(bytes, name, json) {
  const end = bytes.byteLength - 56;
  if (end <= 0 || utf8(bytes.slice(-8)) !== 'NICOPK05') return null;
  const footer = new DataView(bytes), stored = Number(footer.getBigUint64(end, true)), expanded = Number(footer.getBigUint64(end + 8, true));
  if (stored <= 0 || stored > end || expanded <= 0 || expanded > MAX_FULL_APP || expanded > 1032 * stored) return null;
  const buffer = nicotine.inflate(bytes.slice(end - stored, end), expanded), view = new DataView(buffer);
  let found = null;
  for (let offset = 0; offset < buffer.byteLength;) {
    if (offset + 8 > buffer.byteLength) return null;
    const length = view.getUint32(offset, true), metadataLength = view.getUint32(offset + 4, true), start = offset + 8;
    if (metadataLength > length || start + length > buffer.byteLength) return null;
    const metadata = JSON.parse(utf8(buffer.slice(start, start + metadataLength)));
    if (metadata.name === name) {
      const bytes = buffer.slice(start + metadataLength, start + length);
      found = json ? JSON.parse(utf8(bytes)) : bytes;
    }
    offset = start + length;
  }
  return found;
}
