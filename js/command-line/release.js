import { File } from '../nicotine/file.js';

// Prefer the launched application's release. Standalone utility components
// retain their parent collection's metadata without bundling its other tools.
export function releaseMetadata() {
  if (nicotine.packaged) {
    const directory = File.directory();
    const entry = directory.entry.replace(/[^/]+$/, '') + 'resource.json';
    const own = directory.components[entry];
    if (own?.version) return own;
    const parent = Object.values(directory.components).find(metadata =>
      metadata.identifier === 'com.thingcontrol.busybox' && metadata.version);
    if (parent) return parent;
  } else {
    let folder = nicotine.entry.replace(/\\/g, '/').replace(/[^/]+$/, '');
    while (folder) {
      let text;
      try { text = File.open(folder + 'resource.json').text(); } catch (_) {}
      if (text) {
        const metadata = JSON.parse(text);
        if (metadata.version) return metadata;
      }
      folder = folder.replace(/[^/]+\/$/, '');
      if (folder === '/') break;
    }
  }
  throw Error('Missing command-line application release metadata');
}

export function versionLabel(name) {
  const release = releaseMetadata();
  return name + ' (Nicotine ' + release.title + ') ' + release.version;
}

export function showRequestedVersion(args, name, io) {
  if (args.length !== 1 || args[0] !== '--version') return false;
  nicotine.startup('console');
  io.print(versionLabel(name));
  return true;
}
