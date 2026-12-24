// Collections store each applet's command beside its own platform metadata.
export function hasApplet(io, directory, folder, name) {
  if (typeof name !== 'string' || !name || name === '.' || name === '..' || /[/\\\0]/.test(name))
    return false;
  const path = folder + name + '/';
  const resource = path + 'resource.json';
  let metadata;
  if (directory) {
    if (!Object.hasOwn(directory.files, path + 'command.js')) return false;
    metadata = directory.components[resource];
  } else {
    if (!io.exists(resource) || !io.exists(path + 'command.js')) return false;
    metadata = JSON.parse(io.text(resource));
  }
  return metadata?.interface === 'console' &&
    (!metadata.platforms || metadata.platforms.includes(nicotine.platform));
}
