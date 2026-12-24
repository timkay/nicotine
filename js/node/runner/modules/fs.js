import { normalizeWin32 } from '../../path-normalize.js';
import { collectBytes } from '../../../collect-bytes.js';
import { arrayBuffer, asBytes, decodeText } from '../../data.js';
import { NodeError } from '../../errors.js';
import { host } from '../host.js';
import { fileURLToPath, dirnameWin32 } from '../paths.js';
import { Buffer, kMaxLength } from '../../buffer.js';
import { Readable, Writable } from '../../stream.js';
import { register } from '../registry.js';
import {Descriptors, openConstants} from '../fs-descriptor/adapter.js';

const ERRNO = {4:'EINTR', 6:'ENXIO', 9:'EBADF', 30:'EROFS', 32:'EPIPE', 40:'ELOOP', 62:'ELOOP', 1: 'EPERM', 2: 'ENOENT', 13: 'EACCES', 17: 'EEXIST', 20: 'ENOTDIR', 21: 'EISDIR', 22: 'EINVAL', 28: 'ENOSPC', 39: 'ENOTEMPTY', 41: 'ENOTEMPTY', 66: 'ENOTEMPTY'};
export const constants = Object.freeze({F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1, ...openConstants});


let descriptorAdapter;
function descriptors() { return descriptorAdapter ??= new Descriptors(); }
function validFd(fd) {
  if (!Number.isInteger(fd) || fd < 0) throw new NodeError('ERR_OUT_OF_RANGE', 'Invalid file descriptor');
  return fd;
}
function fdFailure(operation, fd) {
  const code = ERRNO[descriptors().errno()] || 'EIO';
  throw new NodeError(code, operation + ' failed: ' + fd);
}
function fileMode(mode = 0o666) {
  const value = typeof mode === 'string' && /^[0-7]+$/.test(mode) ? parseInt(mode, 8) : mode;
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff)
    throw new NodeError('ERR_OUT_OF_RANGE', 'Invalid file mode');
  return value & 0o7777;
}
function fileFlags(flags) {
  if (Number.isInteger(flags) && flags >= 0) return flags;
  const {O_RDONLY:r, O_WRONLY:w, O_RDWR:rw, O_CREAT:c, O_TRUNC:t, O_APPEND:a, O_EXCL:x, O_SYNC:sync=0} = constants;
  const values = {r, 'r+':rw, rs:r|sync, 'rs+':rw|sync,
    w:w|c|t, wx:w|c|t|x, xw:w|c|t|x, 'w+':rw|c|t, 'wx+':rw|c|t|x, 'xw+':rw|c|t|x,
    a:w|c|a, ax:w|c|a|x, xa:w|c|a|x, 'a+':rw|c|a, 'ax+':rw|c|a|x, 'xa+':rw|c|a|x};
  if (!Object.hasOwn(values, flags)) throw new NodeError('ERR_INVALID_ARG_VALUE', 'Invalid file flag');
  return values[flags];
}
export function openSync(path, flags = 'r', mode = 0o666) {
  const file = absolute(path);
  const fd = descriptors().open(file, fileFlags(flags), fileMode(mode));
  if (fd < 0) fdFailure('open', file);
  return fd;
}
export function closeSync(fd) {
  if (descriptors().close(validFd(fd)) !== 0) fdFailure('close', fd);
}
export function fchmodSync(fd, mode) {
  if (descriptors().chmod(validFd(fd), fileMode(mode)) !== 0) fdFailure('fchmod', fd);
}
export function fstatSync(fd) {
  const value = descriptors().stat(validFd(fd));
  if (!value) fdFailure('fstat', fd);
  return stats(value);
}
function byteRange(buffer, offset = 0, length = buffer.byteLength - offset) {
  const bytes = asBytes(buffer);
  if (!Number.isInteger(offset) || !Number.isInteger(length) || offset < 0 || length < 0 || offset + length > bytes.byteLength)
    throw new NodeError('ERR_OUT_OF_RANGE', 'Invalid buffer range');
  return bytes.subarray(offset, offset + length);
}
function filePosition(position) {
  if (position === undefined || position === null) return null;
  if ((typeof position === 'bigint' && position >= 0n) || (Number.isSafeInteger(position) && position >= 0)) return position;
  throw new NodeError('ERR_OUT_OF_RANGE', 'Invalid file position');
}
function readDescriptor(fd, bytes, position) {
  let count;
  do { count = descriptors().read(fd, bytes, position); }
  while (count < 0 && descriptors().errno() === 4);
  if (count < 0) fdFailure('read', fd);
  return count;
}
export function readSync(fd, buffer, offset = 0, length = buffer.byteLength - offset, position = null) {
  validFd(fd);
  const range = byteRange(buffer, offset, length), bytes = new ArrayBuffer(range.byteLength);
  const count = readDescriptor(fd, bytes, filePosition(position));
  range.set(new Uint8Array(bytes, 0, count));
  return count;
}
export function writeSync(fd, buffer, offset, length, position) {
  validFd(fd);
  if (typeof buffer === 'string') {
    const bytes = decodeText(buffer, typeof length === 'string' ? length : 'utf8');
    position = offset; buffer = bytes; offset = 0; length = bytes.byteLength;
  }
  const bytes = byteRange(buffer, offset ?? 0, length ?? buffer.byteLength - (offset ?? 0));
  let count;
  do { count = descriptors().write(fd, arrayBuffer(bytes), filePosition(position)); }
  while (count < 0 && descriptors().errno() === 4);
  if (count < 0) fdFailure('write', fd);
  return count;
}

export function accessSync(path, mode = constants.F_OK) {
  if (!Number.isInteger(mode) || mode < 0 || mode > 7) throw new NodeError('ERR_OUT_OF_RANGE', 'Invalid access mode');
  const file = asPath(path);
  try { host().access(file, mode); } catch (error) { ioError(error, file); }
}

export function fsyncSync(fd) {
  if (!Number.isInteger(fd) || fd < 0) throw new NodeError('ERR_OUT_OF_RANGE', 'Invalid file descriptor');
  try { host().sync(fd); } catch (error) { throw ioError(error, String(fd)); }
}

export function chmodSync(path, mode) {
  const value = typeof mode === 'string' && /^[0-7]+$/.test(mode) ? parseInt(mode, 8) : mode;
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff)
    throw new NodeError('ERR_OUT_OF_RANGE', 'Invalid permission mode');
  const file = asPath(path);
  try { host().chmod(file, value & 0o7777); } catch (error) { ioError(error, file); }
}

export function rmdirSync(path) {
  const file = asPath(path);
  try { host().rmdir(file); } catch (error) { ioError(error, file); }
}

function asPath(value) {
  if (typeof value === 'string') return value.startsWith('file:') ? fileURLToPath(value) : value;
  if (value && typeof value.href === 'string' && String(value.protocol || value.href).startsWith('file'))
    return fileURLToPath(value.href);
  throw new NodeError('ERR_INVALID_ARG_TYPE', 'path must be a string or file URL');
}

function absolute(path) {
  const file = asPath(path);
  if (!file || nicotine.platform === 'windows' || file.startsWith('/')) return file;
  // Let the kernel resolve '..' after following any preceding symbolic link.
  return host().cwd() + '/' + file;
}

function isRoot(file) {
  if (nicotine.platform !== 'windows') return file === '/';
  if (/^[A-Za-z]:$/.test(file)) return true;
  let normalized = file.replaceAll('/', '\\');
  if (/^\\\\[?.]\\UNC\\/i.test(normalized)) normalized = '\\\\' + normalized.slice(8);
  else if (/^\\\\[?.]\\/.test(normalized)) normalized = normalized.slice(4);
  normalized = normalizeWin32(normalized);
  return /^\\+$/.test(normalized) || /^[A-Za-z]:\\?$/.test(normalized) ||
    /^\\\\[^\\]+\\+[^\\]+\\?$/.test(normalized);
}

function ioError(error, file) {
  const code = error?.code && error.code !== 'EIO' ? error.code : ERRNO[host().errno()] || 'EIO';
  throw new NodeError(code, (error?.message || 'filesystem error') + ': ' + file);
}

function encodingOf(options) {
  if (typeof options === 'string') return options;
  return options?.encoding;
}

export class Stats {
  constructor() {
    for (const name of ['dev', 'ino', 'mode', 'nlink', 'uid', 'gid', 'rdev', 'size', 'blksize', 'blocks'])
      this[name] = undefined;
    for (const name of ['atime', 'mtime', 'ctime', 'birthtime']) {
      this[name + 'Ms'] = undefined;
      this[name] = new Date(NaN);
    }
  }
  _type(value) { return (this.mode & 0xf000) === value; }
  isFile() { return this._type(0x8000); }
  isDirectory() { return this._type(0x4000); }
  isSymbolicLink() { return this._type(0xa000); }
  isBlockDevice() { return this._type(0x6000); }
  isCharacterDevice() { return this._type(0x2000); }
  isFIFO() { return this._type(0x1000); }
  isSocket() { return this._type(0xc000); }
}

function stats(info) {
  const result = new Stats();
  Object.assign(result, {
    size: Number(info.size), uid: info.uid, gid: info.gid,
    mode: info.mode ?? (info.symlink ? 0xa000 : info.directory ? 0x4000 : 0x8000),
    ino: info.inode === undefined ? undefined : Number(info.inode),
    nlink: info.links,
    blocks: info.allocated === undefined ? undefined : Number(info.allocated / 512n),
  });
  for (const name of ['atime', 'mtime', 'ctime', 'birthtime']) {
    const nanoseconds = info[name + 'Ns'];
    if (nanoseconds !== undefined) {
      result[name + 'Ms'] = Number(nanoseconds) / 1e6;
      result[name] = new Date(result[name + 'Ms']);
    }
  }
  return result;
}

function inspect(file, follow) {
  let info;
  try { info = host().metadata(file, follow); }
  catch (error) { throw ioError(error, file); }
  if (!info) throw new NodeError(host().errno() === 20 ? 'ENOTDIR' : 'ENOENT', "no such file or directory, stat '" + file + "'");
  return stats(info);
}

function* descriptorChunks(fd) {
  for (;;) {
    const bytes = new ArrayBuffer(65536);
    const count = readDescriptor(fd, bytes, null);
    if (!count) return;
    yield count === bytes.byteLength ? bytes : bytes.transfer(count);
  }
}

export function readFileSync(path, options) {
  const fd = typeof path === 'number' ? validFd(path) : null;
  const file = fd === null ? asPath(path) : String(fd);
  try {
    const bytes = Buffer.from(fd === null ? host().bytes(file) : collectBytes(descriptorChunks(fd)));
    if (fd !== null && bytes.byteLength > kMaxLength)
      throw new NodeError('ERR_OUT_OF_RANGE', 'size is out of range: ' + file);
    const encoding = encodingOf(options);
    return encoding ? bytes.toString(encoding) : bytes;
  } catch (error) {
    if (error instanceof NodeError) throw error;
    throw ioError(error, file);
  }
}

export function writeFileSync(path, data, options) {
  const existing = typeof path === 'number' ? validFd(path) : null;
  const file = existing === null ? asPath(path) : String(existing);
  const encoding = encodingOf(options);
  const bytes = typeof data === 'string' ? decodeText(data, encoding || 'utf8') : asBytes(data);
  const flag = typeof options === 'object' ? options.flag : undefined;
  const append = flag === 'a' || flag === 'a+';
  const exclusive = flag === 'wx' || flag === 'ax';
  let fd;
  try { fd = existing ?? host().create(file, append, options?.mode ?? 0o666, !append, exclusive); }
  catch (error) { throw ioError(error, file); }
  try {
    let offset = 0;
    while (offset < bytes.byteLength) {
      const count = writeSync(fd, bytes, offset, bytes.byteLength - offset, null);
      if (!count) throw new NodeError('EIO', 'Write made no progress');
      offset += count;
    }
  }
  catch (error) { throw ioError(error, file); }
  finally { if (existing === null) host().close(fd); }
}

export function appendFileSync(path, data, options) {
  const settings = typeof options === 'string' ? {encoding: options} : {...options};
  if (settings.flag === undefined) settings.flag = 'a';
  // writeFileSync currently implements only these open modes. In particular,
  // do not treat an unfamiliar append flag as a truncating write.
  if (!['a', 'a+', 'ax', 'w', 'wx'].includes(settings.flag))
    throw new NodeError('ERR_INVALID_ARG_VALUE', 'Unsupported append file flag');
  return writeFileSync(path, data, settings);
}

export function statSync(path) { return inspect(asPath(path), true); }
export function lstatSync(path) { return inspect(asPath(path), false); }

export function mkdirSync(path, options) {
  const file = asPath(path);
  const recursive = options === true || !!options?.recursive;
  const mode = typeof options === 'object' && options.mode !== undefined ? options.mode : 0o777;
  const create = directory => {
    try { host().mkdir(directory, mode); }
    catch (error) { throw ioError(error, directory); }
  };
  if (!recursive) { create(file); return; }
  if (host().exists(file)) {
    if (statSync(file).isDirectory()) return;
    throw new NodeError('EEXIST', 'Cannot create directory: ' + file);
  }
  const parent = nicotine.platform === 'windows' ? dirnameWin32(file) : file.replace(/\/[^/]*$/, '') || '/';
  if (parent !== file) {
    try { mkdirSync(parent, {recursive: true, mode}); }
    catch (error) {
      if (error.code === 'EEXIST') throw new NodeError('ENOTDIR', 'Not a directory: ' + parent);
      throw error;
    }
  }
  try { create(file); }
  catch (error) {
    // Another process can create a parent after our existence check.
    if (error.code !== 'EEXIST' || !statSync(file).isDirectory()) throw error;
  }
}

// Node's mkdtemp appends six random characters and creates the directory
// exclusively. A collision is retried rather than reusing an existing path.
export function mkdtempSync(prefix, options) {
  const base = Buffer.isBuffer(prefix) || prefix instanceof Uint8Array
    ? Buffer.from(prefix).toString() : asPath(prefix);
  const encoding = encodingOf(options);
  if (encoding && encoding !== 'buffer' && !Buffer.isEncoding(encoding))
    throw new NodeError('ERR_INVALID_ARG_VALUE', 'Invalid temporary directory encoding');
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let attempt = 0; attempt < 128; attempt++) {
    let suffix = '';
    while (suffix.length < 6) {
      for (const byte of host().randomBytes(12)) {
        if (byte < 248) suffix += alphabet[byte % alphabet.length];
        if (suffix.length === 6) break;
      }
    }
    const directory = base + suffix;
    try { mkdirSync(directory, {mode: 0o700}); }
    catch (error) { if (error.code === 'EEXIST') continue; throw error; }
    if (encoding === 'buffer') return Buffer.from(directory);
    return encoding && encoding !== 'utf8' && encoding !== 'utf-8'
      ? Buffer.from(directory).toString(encoding) : directory;
  }
  throw new NodeError('EEXIST', 'Unable to create a unique temporary directory');
}

export function readdirSync(path) {
  const file = asPath(path);
  try { return host().list(file).filter(name => name !== '.' && name !== '..'); }
  catch (error) { throw ioError(error, file); }
}

export function existsSync(path) {
  try { return host().exists(asPath(path)); }
  catch { return false; }
}

export function realpathSync(path) {
  const file = asPath(path);
  try { return host().realpath(file); }
  catch (error) { throw ioError(error, file); }
}

export function unlinkSync(path) {
  const file = asPath(path);
  try { host().unlink(file); }
  catch (error) { throw ioError(error, file); }
}

export function renameSync(from, to) {
  try { host().rename(asPath(from), asPath(to)); }
  catch (error) { throw ioError(error, asPath(from)); }
}

export function rmSync(path, options = {}) {
  const requested = asPath(path);
  if (!requested) {
    if (options.force) return;
    throw new NodeError('ENOENT', 'Empty removal path');
  }
  const pathToRemove = absolute(requested);
  const file = nicotine.platform === 'windows' ? pathToRemove : pathToRemove.replace(/\/+$/, '') || '/';
  if (isRoot(file)) throw new NodeError('ERR_INVALID_ARG_VALUE', 'refusing to remove ' + file);
  let info;
  try { info = host().metadata(file, false); }
  catch (error) { throw ioError(error, file); }
  if (!info) {
    if (options.force) return;
    throw new NodeError('ENOENT', "no such file or directory, rm '" + file + "'");
  }
  if (info.symlink || !info.directory) { unlinkSync(file); return; }
  let real = file;
  try { real = host().realpath(file); } catch { /* keep the lexical path */ }
  if (isRoot(real)) throw new NodeError('ERR_INVALID_ARG_VALUE', 'refusing to remove ' + file);
  if (!options.recursive) throw new NodeError('ERR_FS_EISDIR', file);
  for (const name of readdirSync(file)) rmSync(file + '/' + name, options);
  try { host().rmdir(file); }
  catch (error) { throw ioError(error, file); }
}

function writeAll(fd, bytes) {
  const view = asBytes(bytes);
  let offset = 0;
  while (offset < view.length) {
    const count = host().writeBytes(fd, arrayBuffer(view.subarray(offset)));
    if (count <= 0) throw new NodeError('EIO', 'short write');
    offset += count;
  }
}

export function ReadStream(path, options = {}) {
  if (!(this instanceof ReadStream)) return new ReadStream(path, options);
  const file = asPath(path);
  let fd;
  try { fd = host().open(absolute(file)); }
  catch (error) { throw ioError(error, file); }
  const size = options.highWaterMark || 65536;
  let closed = false;
  const close = () => { if (!closed) { closed = true; this.fd = null; try { host().close(fd); } catch { /* already closed */ } } };
  Object.assign(this, new Readable({highWaterMark: size}));
  const stream = this;
  stream.path = file;
  stream.fd = fd;
  Promise.resolve().then(() => { if (!stream.destroyed) { stream.emit('open', fd); stream.emit('ready'); } });
  stream._read = () => {
    let bytes;
    try { bytes = host().read(fd, size); }
    catch (error) { stream.destroy(ioError(error, file)); return; }
    if (!bytes.byteLength) { stream.push(null); return; }
    stream.push(Buffer.from(bytes));
  };
  stream._destroy = (error, callback) => { close(); callback(error); };
  stream.once('end', () => stream.destroy());
  return stream;
}

export function WriteStream(path, options = {}) {
  if (!(this instanceof WriteStream)) return new WriteStream(path, options);
  const file = asPath(path);
  const flags = options.flags || 'w';
  const append = flags.includes('a');
  let fd;
  try { fd = host().create(absolute(file), append, options.mode ?? 0o666, !append, flags.includes('x')); }
  catch (error) { throw ioError(error, file); }
  let closed = false;
  const close = () => { if (!closed) { closed = true; this.fd = null; try { host().close(fd); } catch { /* already closed */ } } };
  Object.assign(this, new Writable({
    write(chunk, encoding, callback) {
      try { writeAll(fd, chunk); }
      catch (error) { close(); callback(ioError(error, file)); return; }
      callback();
    },
    final(callback) { callback(); },
    destroy(error, callback) { close(); callback(error); },
  }));
  this.path = file;
  this.fd = fd;
  this.once('finish', () => this.destroy());
  Promise.resolve().then(() => { if (!this.destroyed) { this.emit('open', fd); this.emit('ready'); } });
}

// Older wrappers such as graceful-fs invoke these constructors with .apply().
Object.setPrototypeOf(ReadStream.prototype, Readable.prototype);
Object.setPrototypeOf(WriteStream.prototype, Writable.prototype);
export function createReadStream(path, options) { return new ReadStream(path, options); }
export function createWriteStream(path, options) { return new WriteStream(path, options); }


function asyncify(fn) { return (...args) => Promise.resolve().then(() => fn(...args)); }

// Deliver filesystem results later, without treating a user callback exception
// as an I/O error or invoking that callback twice. The host file operations
// remain synchronous; this adapter does not claim worker-thread disk I/O.
function callbackify(fn) {
  return (...args) => {
    const callback = args.pop();
    if (typeof callback !== 'function')
      throw new NodeError('ERR_INVALID_ARG_TYPE', 'callback must be a function');
    Promise.resolve().then(() => fn(...args)).then(
      value => callback(null, value), error => callback(error));
  };
}

export const readFile = callbackify(readFileSync);
export const writeFile = callbackify(writeFileSync);
export const appendFile = callbackify(appendFileSync);
export const stat = callbackify(statSync);
export const lstat = callbackify(lstatSync);
export const mkdir = callbackify(mkdirSync);
export const mkdtemp = callbackify(mkdtempSync);
export const readdir = callbackify(readdirSync);
export const realpath = callbackify(realpathSync);
export const unlink = callbackify(unlinkSync);
export const rename = callbackify(renameSync);
export const rm = callbackify(rmSync);
export const access = callbackify(accessSync);
export const chmod = callbackify(chmodSync);
export const rmdir = callbackify(rmdirSync);
export const fsync = callbackify(fsyncSync);
export const open = callbackify(openSync);
export const close = callbackify(closeSync);
export const fchmod = callbackify(fchmodSync);
export const fstat = callbackify(fstatSync);
export function read(fd, buffer, offset, length, position, callback) {
  if (typeof callback !== 'function') throw new NodeError('ERR_INVALID_ARG_TYPE', 'callback must be a function');
  Promise.resolve().then(() => readSync(fd, buffer, offset, length, position))
    .then(count => callback(null, count, buffer), error => callback(error));
}
export function write(fd, buffer, ...args) {
  const callback = args.pop();
  if (typeof callback !== 'function') throw new NodeError('ERR_INVALID_ARG_TYPE', 'callback must be a function');
  Promise.resolve().then(() => writeSync(fd, buffer, ...args))
    .then(count => callback(null, count, buffer), error => callback(error));
}

export class FileHandle {
  constructor(fd) { this.fd = fd; }
  _fd() { if (this.fd < 0) throw new NodeError('EBADF', 'FileHandle is closed'); return this.fd; }
  async read(buffer = Buffer.alloc(16384), offset = 0, length = buffer.byteLength - offset, position = null) {
    if (!ArrayBuffer.isView(buffer)) {
      const options = buffer || {}; buffer = options.buffer || Buffer.alloc(16384);
      offset = options.offset ?? 0; length = options.length ?? buffer.byteLength - offset; position = options.position ?? null;
    }
    return {bytesRead:readSync(this._fd(), buffer, offset, length, position), buffer};
  }
  async readFile(options) { return readFileSync(this._fd(), options); }
  async writeFile(data, options) { writeFileSync(this._fd(), data, options); }
  async stat() { return fstatSync(this._fd()); }
  async sync() { fsyncSync(this._fd()); }
  async chmod(mode) { fchmodSync(this._fd(), mode); }
  close() {
    if (!this._closing) this._closing = Promise.resolve().then(() => {
      const fd = this._fd(); this.fd = -1; closeSync(fd);
    });
    return this._closing;
  }
}


// Both forms already delegate canonicalization to the OS adapter.
realpathSync.native = realpathSync;
realpath.native = realpath;

export const promises = {
  open: async (path, flags = 'r', mode = 0o666) => new FileHandle(openSync(path, flags, mode)),
  access: asyncify(accessSync), chmod: asyncify(chmodSync), rmdir: asyncify(rmdirSync),
  readFile: asyncify(readFileSync), writeFile: asyncify(writeFileSync), appendFile: asyncify(appendFileSync), mkdir: asyncify(mkdirSync), mkdtemp: asyncify(mkdtempSync),
  rm: asyncify(rmSync), readdir: asyncify(readdirSync), stat: asyncify(statSync), lstat: asyncify(lstatSync),
  realpath: asyncify(realpathSync), unlink: asyncify(unlinkSync), rename: asyncify(renameSync),
};

const api = {
  constants, open, close, read, write, fchmod, fstat, openSync, closeSync, readSync, writeSync, fchmodSync, fstatSync, access, chmod, rmdir, fsync, fsyncSync, accessSync, chmodSync, rmdirSync,
  Stats,
  readFile, writeFile, appendFile, stat, lstat, mkdir, mkdtemp, readdir, realpath, unlink, rename, rm,
  readFileSync, writeFileSync, appendFileSync, statSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, existsSync, realpathSync,
  unlinkSync, renameSync, rmSync, ReadStream, WriteStream, createReadStream, createWriteStream, promises,
};
export default api;
register('fs', api);
