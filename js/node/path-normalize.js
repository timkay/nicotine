function segments(path, separator, absolute) {
  const result = [];
  for (const part of path.split(separator)) {
    if (!part || part === '.') continue;
    if (part === '..' && result.length && result[result.length - 1] !== '..') result.pop();
    else if (part !== '..' || !absolute) result.push(part);
  }
  return result;
}

function requirePath(path) {
  if (typeof path !== 'string') throw new TypeError('Path must be a string');
}

export function normalizePosix(path) {
  requirePath(path);
  if (!path) return '.';
  const absolute = path.startsWith('/');
  let result = segments(path, '/', absolute).join('/');
  if (!result && !absolute) result = '.';
  if (result && path.endsWith('/')) result += '/';
  return (absolute ? '/' : '') + result;
}

export function normalizeWin32(path) {
  requirePath(path);
  if (!path) return '.';
  const text = path.replaceAll('/', '\\');
  let root = '', tail = text, absolute = false;
  // UNC shares form a root: .. cannot walk above the share.
  const unc = /^\\\\([^\\]+)\\+([^\\]+)(?:\\+|$)/.exec(text);
  if (unc) {
    root = '\\\\' + unc[1] + '\\' + unc[2] + '\\';
    tail = text.slice(unc[0].length);
    absolute = true;
  } else if (/^[A-Za-z]:/.test(text)) {
    root = text.slice(0, 2);
    tail = text.slice(2);
    absolute = tail.startsWith('\\');
    if (absolute) root += '\\';
  } else if (text.startsWith('\\')) {
    root = '\\';
    absolute = true;
  }
  let result = segments(tail, '\\', absolute).join('\\');
  if (!result && !absolute) result = '.';
  if (result && text.endsWith('\\')) result += '\\';
  // Removing a leading relative component must keep the result relative.
  if (!root && text.includes(':') && (/^[A-Za-z]:/.test(result) || /:(?:\\|$)/.test(text)))
    return '.\\' + result;
  return root + result;
}
