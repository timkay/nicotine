import { bundleDirectoryBytes, bundleFileBytes } from '../bundle-identity.js';
import { File } from '../file.js';
import { sha256 } from '../hash.js';

function requiresCapabilities(component) {
  return component.ios?.native_frameworks?.length ||
    Object.keys(component.ios?.entitlements || {}).length ||
    Object.keys(component.plist || {}).some(key => key.endsWith('UsageDescription') || key === 'NSBonjourServices');
}

// Call only after signature verification. Catalog hints never authorize native
// code: compare the authenticated source with the receipt inside the signed IPA.
export function checkNativeCapabilities(directory, installed, sourceHash) {
  const required = Object.entries(directory.components || {}).filter(([, component]) =>
    requiresCapabilities(component));
  if (!required.length) return;
  if (installed?.format !== 1 || !Array.isArray(installed.providers))
    throw Error('Update Launcher to install this app’s native providers.');
  const names = new Set();
  for (const [resource, component] of required) {
    if (Object.keys(component.ios?.entitlements || {}).length)
      throw Error('Update Launcher with provisioning support for this app’s entitlements.');
    for (const [key, value] of Object.entries(component.plist || {})) {
      if (key.endsWith('UsageDescription') && !installed.permissions?.[key])
        throw Error('Update Launcher for the required ' + key + ' permission.');
      if (key === 'NSBonjourServices' && (!Array.isArray(value) ||
          value.some(service => !installed.permissions?.[key]?.includes(service))))
        throw Error('Update Launcher for the required local-network services.');
    }
    for (const native of component.ios?.native_frameworks || []) {
      if (names.has(native.name)) throw Error('Conflicting native provider declarations.');
      names.add(native.name);
      const provider = installed.providers.find(value => value.name === native.name && value.owner === component.identifier);
      if (!provider || provider.interface_version !== (native.interface_version ?? 1) ||
          JSON.stringify([...provider.frameworks].sort()) !== JSON.stringify([...(native.frameworks || [])].sort()) ||
          provider.minimum_version !== (component.ios.minimum_version || '16.0'))
        throw Error('Update Launcher for native provider ' + native.name + '.');
      const sources = native.sources.map(name => {
        if (typeof name !== 'string' || name.split('/').some(part => !part || part === '.' || part === '..') || name.includes('\\'))
          throw Error('Invalid native provider source path.');
        return resource.replace(/[^/]+$/, '') + name;
      });
      if (JSON.stringify(sources.slice().sort()) !== JSON.stringify(Object.keys(provider.source_hashes).sort()) ||
          sources.some(name => sourceHash(name) !== provider.source_hashes[name]))
        throw Error('Update Launcher for changed native source in ' + native.name + '.');
    }
  }
}

export function verifyNativeCapabilities(bytes) {
  const directory = bundleDirectoryBytes(bytes);
  if (!directory) throw Error('Invalid application bundle.');
  if (!Object.values(directory.components || {}).some(requiresCapabilities)) return;
  const objc = Native.library('/usr/lib/libobjc.A.dylib');
  const bundle = Native.objc(Native.objc(objc.ptr.objc_getClass('NSBundle')).ptr.mainBundle());
  const resources = Native.objc(bundle.ptr.resourcePath()).str.UTF8String();
  let installed;
  try { installed = JSON.parse(File.open(resources + '/native-capabilities.json').text()); }
  catch (_) { throw Error('Update Launcher to install this app’s native providers.'); }
  checkNativeCapabilities(directory, installed, name => {
    const source = bundleFileBytes(bytes, name);
    if (!source) throw Error('Missing reviewed native source: ' + name);
    return sha256(source);
  });
}
