import { NodeError } from '../errors.js';

// The suffix selects a package.json script. A #fragment continues to select a
// file; combining the two would make it unclear which program owns arguments.
export function packageCommand(value) {
  if (!value.startsWith('npm:') && !/^https?:\/\//.test(value)) return null;
  const separator = value.lastIndexOf('::');
  if (separator < 0) return null;
  // An IPv6 address in a URL is not a script selector.
  if (/^https?:\/\/\[/.test(value) && separator < value.indexOf(']')) return null;
  const specifier = value.slice(0, separator), name = value.slice(separator + 2);
  if (specifier.includes('#') || !/^[A-Za-z0-9_.:-]+$/.test(name))
    throw new NodeError('ERR_INVALID_ARG_VALUE', 'Expected PACKAGE::script-name without a file fragment');
  return {specifier, name};
}

export function scriptCommand(manifest, name) {
  if (!Object.hasOwn(manifest.scripts || {}, name) || typeof manifest.scripts[name] !== 'string')
    throw new NodeError('ERR_INVALID_ARG_VALUE', 'Missing package script: ' + name);
  return manifest.scripts[name];
}
