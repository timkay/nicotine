// Parse without normalizing: Node retains separator spelling in root and dir.
export function parsePath(path, windows) {
  if (typeof path !== 'string') throw new TypeError('Path must be a string');
  const separator = index => path[index] === '/' || (windows && path[index] === '\\');
  let rootLength = 0;
  if (separator(0)) {
    rootLength = 1;
    if (windows && separator(1)) {
      let index = 2;
      while (index < path.length && !separator(index)) index++;
      const serverEnd = index;
      while (index < path.length && separator(index)) index++;
      const shareStart = index;
      while (index < path.length && !separator(index)) index++;
      if (serverEnd > 2 && index > shareStart)
        rootLength = index < path.length ? index + 1 : index;
    }
  } else if (windows && /^[A-Za-z]:/.test(path)) {
    rootLength = separator(2) ? 3 : 2;
  }
  const root = path.slice(0, rootLength);
  let end = path.length;
  while (end > rootLength && separator(end - 1)) end--;
  let start = end;
  while (start > rootLength && !separator(start - 1)) start--;
  const base = path.slice(start, end);
  const dir = start > rootLength ? path.slice(0, start - 1) : root;
  const dot = base.lastIndexOf('.');
  // POSIX path.parse('/..') counts the final dot as an extension only
  // when the component immediately follows the single root separator.
  const rootParent = !windows && rootLength === 1 && start === 1;
  const ext = dot > 0 && (base !== '..' || rootParent) ? base.slice(dot) : '';
  return {root, dir, base, ext, name: ext ? base.slice(0, -ext.length) : base};
}

export const parsePosix = path => parsePath(path, false);
export const parseWin32 = path => parsePath(path, true);
