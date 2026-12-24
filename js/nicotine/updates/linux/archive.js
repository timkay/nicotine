// Archive names are relative POSIX paths. The same rules apply to the signed
// external-asset manifest, archive entries and the persisted verification list.
export function safeFullAppPath(name) {
  return typeof name === 'string' && name.length <= 1024 && name.split('/').length <= 32 &&
    name.split('/').every(part => part.length > 0 && part.length <= 200 && part !== '.' && part !== '..' &&
      !/[\\:\u0000-\u001f\u007f]/.test(part));
}

export class FullAppPaths {
  constructor() { this.entries = new Set(); this.files = new Set(); this.directories = new Set(); }
  add(name, directory = false) {
    if (!safeFullAppPath(name) || this.entries.has(name)) throw Error('Unsafe or oversized full-app archive entry');
    const parts = name.split('/');
    for (let i = 1; i < parts.length; i++) {
      const parent = parts.slice(0, i).join('/');
      if (this.files.has(parent)) throw Error('Full-app archive file/directory collision');
      this.directories.add(parent);
    }
    if (directory) {
      if (this.files.has(name)) throw Error('Full-app archive file/directory collision');
      this.directories.add(name);
    } else {
      if (this.directories.has(name)) throw Error('Full-app archive file/directory collision');
      this.files.add(name);
    }
    this.entries.add(name);
  }
}

// Manifests come from the already verified signed bundle. They bind each
// external resource by name, size and hash; an archive checksum alone does not.
export function verifyExternalAssets(app, files, directories, readManifests, executable) {
  const declared = app.external_assets ?? [];
  if (!Array.isArray(declared)) throw Error('Invalid external asset declaration');
  const expected = new Map(), allowedDirectories = new Set(), roots = new Set();
  const assets = [];
  for (const asset of declared) {
    if (!Array.isArray(asset?.platforms)) throw Error('Invalid external asset declaration');
    if (!asset.platforms.includes('linux')) continue;
    if (!safeFullAppPath(asset.name) || asset.name.includes('/') || roots.has(asset.name) ||
        !safeFullAppPath(asset.manifest) || asset.manifest.includes('/')) throw Error('Invalid external asset declaration');
    roots.add(asset.name); allowedDirectories.add(asset.name);
    assets.push(asset);
  }
  const manifests = assets.length && readManifests(assets.map(asset => asset.manifest));
  for (const asset of assets) {
    const manifest = manifests.get(asset.manifest);
    if (manifest?.format !== 1 || !manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files) || !Object.keys(manifest.files).length)
      throw Error('Invalid signed external asset manifest');
    for (const [name, metadata] of Object.entries(manifest.files)) {
      if (!safeFullAppPath(name) || !Number.isSafeInteger(metadata?.bytes) || metadata.bytes < 0 ||
          !/^[a-f0-9]{64}$/.test(metadata.sha256 || '')) throw Error('Invalid signed external asset entry');
      const path = asset.name + '/' + name;
      if (!safeFullAppPath(path) || expected.has(path)) throw Error('Invalid signed external asset path');
      expected.set(path, metadata);
      const parts = path.split('/');
      for (let i = 1; i < parts.length; i++) allowedDirectories.add(parts.slice(0, i).join('/'));
    }
  }
  for (const file of files) {
    if (!file.name.includes('/')) {
      if (file.name !== executable) throw Error('Unexpected full-app archive file');
      continue;
    }
    const entry = expected.get(file.name);
    if (!entry || entry.bytes !== file.bytes || entry.sha256 !== file.sha256)
      throw Error('External asset does not match its signed manifest');
    expected.delete(file.name);
  }
  if (expected.size) throw Error('Full-app archive is missing signed external assets');
  for (const directory of directories) if (!allowedDirectories.has(directory))
    throw Error('Unexpected full-app archive directory');
}
