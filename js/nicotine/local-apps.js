// The build directory is discovered from the executable location, never from a
// second maintained app inventory. Callers supply filesystem operations.
export function findBuildDirectory(executable, platform, exists) {
  let directory = executable.replaceAll('\\', '/').replace(/\/[^/]*$/, '');
  for (let depth = 0; depth < 8 && directory; depth++) {
    if (directory.endsWith('/build/' + platform) && exists(directory)) return directory;
    const candidate = directory + '/build/' + platform;
    if (exists(candidate)) return candidate;
    const parent = directory.replace(/\/[^/]*$/, '');
    if (parent === directory) break;
    directory = parent;
  }
  return null;
}

export function localApplicationPath(directory, id, metadata, platform) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw Error('Invalid local app identifier');
  if (platform !== 'macos') return directory + '/' + id + (platform === 'windows' ? '.exe' : '');
  const bundle = metadata.macos_bundle || id + '.app';
  const title = metadata.title;
  for (const name of [bundle, title]) {
    if (typeof name !== 'string' || !name || name === '.' || name === '..' || /[\\/:\x00-\x1f]/.test(name))
      throw Error('Invalid local app name');
  }
  return directory + '/' + bundle + '/Contents/MacOS/' + title;
}
