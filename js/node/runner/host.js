import { bufferOf } from '../../bytes.js';
import { isAbsolute } from './paths.js';

let io;

// Anchor loose built-ins before a script can change the working directory.
let sourceCwd;
export function bind(value) {
  io = value;
  if (!nicotine.packaged) sourceCwd = value.cwd();
}

export function host() {
  if (!io) throw new Error('node host is not bound');
  return io;
}

export function internalBytes(path) {
  if (nicotine.packaged) return nicotine.file(path);
  return bufferOf(host().bytes(isAbsolute(path) ? path : sourceCwd + '/' + path));
}
