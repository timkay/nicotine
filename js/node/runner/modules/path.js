import { normalizePosix, normalizeWin32 } from '../../path-normalize.js';
import { parsePosix, parseWin32 } from '../../path-parse.js';
import { register } from '../registry.js';
import {
  basenamePosix, dirnamePosix, extnamePosix, joinPosix, relativePosix, resolvePosix,
  joinWin32, relativeWin32, resolveWin32, dirnameWin32, bindPathEnvironment,
} from '../paths.js';


const posix = {
  sep: '/', delimiter: ':',
  parse: parsePosix,
  join: joinPosix, dirname: dirnamePosix, basename: basenamePosix, extname: extnamePosix,
  resolve: (...parts) => resolvePosix(posixCwd, ...parts),
  relative: (from, to) => relativePosix(from, to, posixCwd),
  isAbsolute: path => {
    if (typeof path !== 'string') throw new TypeError('Path must be a string');
    return path.startsWith('/');
  },
  normalize: normalizePosix,
};

const win32 = {
  sep: '\\', delimiter: ';',
  parse: parseWin32,
  join: joinWin32,
  dirname: dirnameWin32,
  basename: (path, extension) => basenamePosix(String(path).replaceAll('\\', '/'), extension),
  extname: path => extnamePosix(String(path).replaceAll('\\', '/')),
  resolve: (...parts) => resolveWin32(cwd, ...parts),
  isAbsolute: path => {
    if (typeof path !== 'string') throw new TypeError('Path must be a string');
    return /^(?:[\\/]|[A-Za-z]:[\\/])/.test(path);
  },
  normalize: normalizeWin32,
  relative: (from, to) => relativeWin32(cwd, from, to),
};

let cwd = () => '/';
function posixCwd() {
  const current = cwd();
  if (nicotine.platform !== 'windows') return current;
  const path = current.replaceAll('\\', '/');
  return path.slice(path.indexOf('/'));
}

export function bindCwd(fn, environment) {
  cwd = fn;
  posix.cwd = fn;
  bindPathEnvironment(environment);
}

posix.posix = win32.posix = posix;
posix.win32 = win32.win32 = win32;

const selected = nicotine.platform === 'windows' ? win32 : posix;

export const normalize = selected.normalize;
export const parse = selected.parse;
export const sep = selected.sep;
export const delimiter = selected.delimiter;
export const join = (...parts) => selected === win32 ? joinWin32(...parts) : joinPosix(...parts);
export const dirname = selected.dirname;
export const basename = selected.basename;
export const extname = selected.extname;
export const resolve = (...parts) => selected.resolve(...parts);
export const relative = selected.relative;
export const isAbsolutePath = selected.isAbsolute;
export { posix, win32, isAbsolutePath as isAbsolute };
export default selected;
register('path', {...selected, posix, win32, resolve, join, dirname, basename, extname, relative});
