import { NodeError } from '../errors.js';
import { host } from './host.js';
import { builtin } from './registry.js';
import { dirnamePosix, dirnameWin32 } from './paths.js';
import { moduleFilename } from '../../module-path.js';
import { isExportName, resolveSpecifier } from './resolver.js';
import { putCjs } from './cjs-bridge.js';

const cache = new Map();
export const cjsBridgePath = moduleFilename(import.meta).replace(/[^/\\]*$/, 'cjs-bridge.js');

function stripShebang(text) {
  return text.startsWith('#!') ? text.slice(text.indexOf('\n') + 1) : text;
}

function dirname(file) {
  return nicotine.platform === 'windows' ? dirnameWin32(file) : dirnamePosix(file);
}

export function loadCjs(filename, sourceText) {
  const real = sourceText === undefined ? host().realpath(filename) : filename;
  const cached = cache.get(real);
  if (cached) return cached.exports;
  const module = {exports: {}, filename: real, id: real, loaded: false, paths: []};
  cache.set(real, module);
  const require = makeRequire(real);
  module.require = require;
  try {
    const source = stripShebang(sourceText === undefined ? host().text(real) : sourceText);
    const runner = new Function('exports', 'require', 'module', '__filename', '__dirname', source);
    runner.call(module.exports, module.exports, require, module, real, dirname(real));
    module.loaded = true;
  } catch (error) {
    cache.delete(real);
    if (error instanceof Error) error.stack = (error.stack || '') + '\n    at CommonJS module (' + real + ')';
    throw error;
  }
  return module.exports;
}

export function makeRequire(parent) {
  function require(specifier) {
    const resolved = resolveSpecifier(parent, specifier, 'cjs');
    if (resolved.kind === 'builtin') {
      const value = builtin(resolved.builtin);
      if (!value) throw new NodeError('ERR_UNKNOWN_BUILTIN_MODULE', 'No such built-in module: ' + specifier);
      return value;
    }
    if (resolved.kind === 'json') return JSON.parse(host().text(resolved.path));
    if (resolved.kind === 'esm') throw new NodeError('ERR_REQUIRE_ESM', resolved.path + ' is an ES module');
    if (resolved.kind !== 'cjs') throw new NodeError('ERR_UNKNOWN_FILE_EXTENSION', specifier);
    return loadCjs(resolved.path);
  }
  require.resolve = specifier => {
    const resolved = resolveSpecifier(parent, specifier, 'cjs');
    if (resolved.kind === 'builtin') return specifier;
    return resolved.path || resolved.id;
  };
  return require;
}

export function cjsBridgeSource(id) {
  const file = id.slice('nicotine-cjs:'.length);
  const exports = loadCjs(file);
  putCjs(id, exports);
  const lines = Object.keys(exports).filter(isExportName)
    .map(name => 'export const ' + name + ' = live[' + JSON.stringify(name) + '];');
  return 'import { takeCjs } from ' + JSON.stringify(cjsBridgePath) + ';\n'
    + 'const live = takeCjs(' + JSON.stringify(id) + ');\nexport default live;\n' + lines.join('\n') + '\n';
}

export { stripShebang };
