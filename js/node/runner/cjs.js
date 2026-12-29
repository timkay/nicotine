import { NodeError, notImplemented } from '../errors.js';
import { host, internalBytes } from './host.js';
import { builtin, builtinSources, BUILTIN_FILES } from './registry.js';
import * as utf8 from '../../utf8.js';
import * as paths from './paths.js';
import * as data from '../data.js';
import * as descriptors from './fs-descriptor/adapter.js';
import * as children from './modules/child_process-platform.js';
import { normalizeWin32 } from '../path-normalize.js';
import { collectBytes } from '../../collect-bytes.js';
import { moduleFilename } from '../../module-path.js';
import { isExportName, resolveSpecifier } from './resolver.js';
import { putCjs } from './cjs-bridge.js';

const applicationModules = new Map();
const internalModules = new Map();
export const cjsBridgePath = moduleFilename(import.meta).replace(/[^/\\]*$/, 'cjs-bridge.js');

function stripShebang(text) {
  return text.startsWith('#!') ? text.slice(text.indexOf('\n') + 1) : text;
}

function dirname(file) {
  return nicotine.platform === 'windows' ? paths.dirnameWin32(file) : paths.dirnamePosix(file);
}

// Built-ins resolve only reviewed dependencies, never a caller's node_modules.
function internalRequire(name) {
  if (name.startsWith('node:')) return requireBuiltin(name.slice(5));
  if (name === '../../errors.js') return {NodeError, notImplemented};
  if (name === '../../../utf8.js') return utf8;
  if (name === '../paths.js') return paths;
  if (name === '../host.js') return {host};
  if (name === '../../data.js') return data;
  if (name === '../fs-descriptor/adapter.js') return descriptors;
  if (name === './child_process-platform.js') return children;
  if (name === '../../path-normalize.js') return {normalizeWin32};
  if (name === '../../../collect-bytes.js') return {collectBytes};
  throw new NodeError('MODULE_NOT_FOUND', 'Unknown internal dependency: ' + name);
}

export function requireBuiltin(name) {
  const id = BUILTIN_FILES[name];
  if (id?.startsWith('nicotine-cjs:')) return loadCjs(id.slice('nicotine-cjs:'.length));
  const value = builtin(name);
  if (!value) throw new NodeError('ERR_UNKNOWN_BUILTIN_MODULE', 'No such built-in module: node:' + name);
  return value;
}

export function loadInternal(path) {
  return evaluate(path, undefined, path);
}

export function loadCjs(filename, sourceText) {
  return evaluate(filename, sourceText, builtinSources.get(filename));
}

function evaluate(filename, sourceText, internal) {
  const cache = internal ? internalModules : applicationModules;
  const real = internal || sourceText !== undefined ? filename : host().realpath(filename);
  const cached = cache.get(real);
  if (cached) return cached.exports;
  const module = {exports: {}, filename: real, id: real, loaded: false, paths: []};
  cache.set(real, module);
  const require = internal ? internalRequire : makeRequire(real);
  module.require = require;
  try {
    if (internal) sourceText = utf8.decodeStrictUTF8(internalBytes(internal));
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
    if (resolved.kind === 'builtin') return requireBuiltin(resolved.builtin);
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
