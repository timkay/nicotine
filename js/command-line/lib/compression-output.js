import { toHex } from '../../hex.js';
import { renameExclusive } from './rename-exclusive.js';

export function compressionInputInfo(io, source, {fileOutput = false} = {}) {
  if (source === '-') return null;
  // File output can remove the original source pathname after writing.
  const info = io.metadata(source, !fileOutput);
  if (!info?.regular || info.symlink) throw Error(source + ': not a regular file');
  return info;
}

export function compressionOutputInfo(io, destination, info, force) {
  const original = io.metadata(destination, false);
  if (original && (!original.regular || original.symlink || original.id === info.id))
    throw Error(destination + ': unsafe output');
  if (original && !force) throw Error(destination + ': output exists (use -f)');
  return original;
}

function unchanged(current, original) {
  return current && current.id === original.id && current.size === original.size &&
    current.mtimeNs === original.mtimeNs && current.ctimeNs === original.ctimeNs;
}

function requireUnchangedSource(io, source, info) {
  if (!unchanged(io.metadata(source, false), info))
    throw Error('Source changed while processing; source retained: ' + source);
}

export function writeCompressionOutput(io, {
  source, info, destination, force, keep,
  original = compressionOutputInfo(io, destination, info, force),
}, write) {
  const separator = io.windows ? Math.max(destination.lastIndexOf('/'), destination.lastIndexOf('\\'))
    : destination.lastIndexOf('/');
  const prefixLength = separator < 0 && io.windows && /^[A-Za-z]:/.test(destination) ? 2 : separator + 1;
  const temporary = destination.slice(0, prefixLength) + '.nicotine-' + toHex(io.randomBytes(12));
  const descriptor = io.create(temporary, false, (info.mode ?? 0o666) & 0o777, true, true);
  let pending = true;
  try {
    let written = false;
    try { write(descriptor); written = true; }
    finally {
      const closeFailed = io.close(descriptor) !== 0;
      if (written && closeFailed) throw Error('Cannot finish writing: ' + destination);
    }
    requireUnchangedSource(io, source, info);
    const current = io.metadata(destination, false);
    if (original ? !unchanged(current, original) : current !== null)
      throw Error('Output changed while processing: ' + destination);
    if (io.windows && (current?.attributes & 1)) {
      const staged = io.metadata(temporary, false);
      if (!staged) throw Error('Staged output disappeared: ' + destination);
      io.renameOverReadOnly(temporary, destination, staged.id);
    } else if (original) io.rename(temporary, destination);
    else if (!renameExclusive(io, temporary, destination, {linkFallback: true}))
      throw Error('Output changed while processing: ' + destination);
    pending = false;
    if (!keep) {
      requireUnchangedSource(io, source, info);
      if (io.windows && (info.attributes & 1)) io.removeById(source, info.id, {ignoreReadOnly: true});
      else io.unlink(source);
    }
  } finally {
    if (pending && io.metadata(temporary, false)) {
      if (io.windows) io.chmod(temporary, 0o600);
      io.unlink(temporary);
    }
  }
}
