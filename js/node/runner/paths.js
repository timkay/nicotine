import { resolveWindows, dirnameWindows } from './windows-path.js';
import { NodeError } from '../errors.js';
import { normalizePosix, normalizeWin32 } from '../path-normalize.js';

export function isAbsolute(path) {
  return typeof path === 'string' && (path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\') || (nicotine.platform === 'windows' && path.startsWith('\\')));
}

export function isRelative(path) {
  return path === '.' || path === '..' || path.startsWith('./') || path.startsWith('../') ||
    (nicotine.platform === 'windows' && (path.startsWith('.\\') || path.startsWith('..\\')));
}

export function joinPosix(...parts) {
  for (const part of parts)
    if (typeof part !== 'string') throw new TypeError('Path must be a string');
  return normalizePosix(parts.filter(Boolean).join('/'));
}

export function dirnamePosix(path) {
  if (typeof path !== 'string') throw new TypeError('Path must be a string');
  const trimmed = path.replace(/\/+$/, '');
  const slash = trimmed.lastIndexOf('/');
  if (slash < 0) return path.startsWith('/') ? '/' : '.';
  if (slash === 1 && path.startsWith('//')) return '//';
  return trimmed.slice(0, slash) || '/';
}

export function basenamePosix(path, extension = '') {
  if (typeof path !== 'string' || typeof extension !== 'string') throw new TypeError('Expected a string');
  const trimmed = path.replace(/\/+$/, '');
  const name = trimmed.slice(trimmed.lastIndexOf('/') + 1);
  if (!extension || extension.length > path.length) return name;
  if (extension === path) return '';
  if (!name) return path;
  return name !== extension && name.endsWith(extension) ? name.slice(0, -extension.length) : name;
}

export function extnamePosix(path) {
  const name = basenamePosix(path);
  const dot = name.lastIndexOf('.');
  return dot <= 0 || name === '..' ? '' : name.slice(dot);
}

// An absolute argument resolves independently of the process working directory,
// even when that directory has been removed. Read the base only if needed.
export function resolvePosix(cwd, ...parts) {
  let path = '';
  for (let index = parts.length - 1; index >= 0; index--) {
    const part = parts[index];
    if (typeof part !== 'string') throw new TypeError('Path must be a string');
    if (!part) continue;
    path = part + '/' + path;
    if (part.startsWith('/')) break;
  }
  if (!path.startsWith('/')) {
    const base = typeof cwd === 'function' ? cwd() : cwd;
    path = base + '/' + path;
  }
  return normalizePosix(path).replace(/\/$/, '') || '/';
}

export function relativePosix(from, to, cwd = '/') {
  const left = resolvePosix(cwd, from).split('/').filter(Boolean);
  const right = resolvePosix(cwd, to).split('/').filter(Boolean);
  let index = 0;
  while (index < left.length && index < right.length && left[index] === right[index]) index++;
  return [...left.slice(index).map(() => '..'), ...right.slice(index)].join('/');
}

export function joinWin32(...parts) {
  for (const part of parts)
    if (typeof part !== 'string') throw new TypeError('Path must be a string');
  const names = parts.filter(Boolean);
  let joined = names.join('\\');
  // A network share starts with a server name in the first nonempty argument.
  if (!/^[\\/]{2}[^\\/]/.test(names[0] || '')) joined = joined.replace(/^[\\/]{2,}/, '\\');
  return normalizeWin32(joined);
}

// The public API and internal resolver use the same upstream algorithm.
let pathEnvironment = () => undefined;
export function bindPathEnvironment(read) { pathEnvironment = read; }
export const dirnameWin32 = dirnameWindows;
export function resolveWin32(cwd, ...parts) {
  return resolveWindows({cwd: typeof cwd === 'function' ? cwd : () => cwd, environment: pathEnvironment}, ...parts);
}

export function relativeWin32(cwd, from, to) {
  if (typeof from !== 'string' || typeof to !== 'string') throw new TypeError('Path must be a string');
  if (from === to) return '';
  const source = resolveWin32(cwd, from);
  const destination = resolveWin32(cwd, to);
  const left = source.split('\\').filter(Boolean);
  const right = destination.split('\\').filter(Boolean);
  let shared = 0;
  while (shared < left.length && shared < right.length &&
         left[shared].toLowerCase() === right[shared].toLowerCase()) shared++;
  if (!shared && left.length && right.length) return destination;
  return [...left.slice(shared).map(() => '..'), ...right.slice(shared)].join('\\');
}

export function pathToFileURL(file) {
  let path = String(file).replaceAll('\\', '/');
  // The existing URL parser cannot reproduce Node/Ada's device-host parsing.
  // Reject unsupported namespace URLs explicitly instead of changing identity.
  if (nicotine.platform === 'windows' && /^[/][/][?.][/]/.test(path) &&
      !path.startsWith('//?/UNC/') && !/^[/][/][?][/][A-Za-z]:[/]/.test(path))
    throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'file URL for this namespace');
  if (nicotine.platform === 'windows' && path.startsWith('//?/UNC/')) path = '//' + path.slice(8);
  else if (nicotine.platform === 'windows' && /^[/][/][?][/][A-Za-z]:[/]/.test(path)) path = path.slice(4);
  if (nicotine.platform === 'windows' && path.startsWith('//')) return 'file://' + path.slice(2).split('/').map(encodeURIComponent).join('/');
  const encode = text => text.split('/').map((part, index) =>
    index === 0 && /^[A-Za-z]:$/.test(part) ? part : encodeURIComponent(part)).join('/');
  if (/^[A-Za-z]:\//.test(path)) return 'file:///' + encode(path);
  return 'file://' + encode(path.startsWith('/') ? path : '/' + path);
}

export function fileURLToPath(url) {
  const text = String(url);
  if (!text.startsWith('file://')) throw new NodeError('ERR_INVALID_URL', 'not a file URL: ' + text);
  const match = /^file:\/\/([^/]*)([^?#]*)/.exec(text);
  if (!match) throw new NodeError('ERR_INVALID_URL', 'not a file URL: ' + text);
  if (/%2f/i.test(match[2]) || (nicotine.platform === 'windows' && /%5c/i.test(match[2])))
    throw new NodeError('ERR_INVALID_FILE_URL_PATH', 'encoded separator in file URL');
  const authority = match[1].toLowerCase() === 'localhost' ? '' : match[1];
  let path = decodeURIComponent(match[2]);
  if (nicotine.platform === 'windows') {
    if (authority) path = '\\\\' + authority + path.replaceAll('/', '\\');
    else {
      if (!/^\/[A-Za-z]:\//.test(path)) throw new NodeError('ERR_INVALID_FILE_URL_PATH', 'file URL must be absolute');
      path = path.slice(1).replaceAll('/', '\\');
    }
  } else if (authority) throw new NodeError('ERR_INVALID_FILE_URL_HOST', authority);
  return path;
}

export function isBundlePath(name) {
  return typeof name === 'string' && !!name.length && !name.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(name) &&
    !/[\\:\0]/.test(name) && name.split('/').every(part => part && part !== '.' && part !== '..');
}
