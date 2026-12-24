import { makeRequire } from '../cjs.js';
import { fileURLToPath, isAbsolute } from '../paths.js';
import { BUILTIN_FILES, builtinName, register } from '../registry.js';
import { NodeError } from '../../errors.js';
import { initModulePaths, modulePaths } from '../module-paths.js';

export const builtinModules = Object.freeze(Object.keys(BUILTIN_FILES).filter(name => name !== 'sqlite'));
export function isBuiltin(name) { return !!builtinName(name); }

export function createRequire(filename) {
  let path = filename;
  if (path && typeof path === 'object' && typeof path.href === 'string') path = path.href;
  if (typeof path !== 'string')
    throw new NodeError('ERR_INVALID_ARG_VALUE', 'createRequire needs an absolute filename or file URL');
  if (path.startsWith('file:')) path = fileURLToPath(path);
  if (!isAbsolute(path))
    throw new NodeError('ERR_INVALID_ARG_VALUE', 'createRequire needs an absolute filename or file URL');
  // Use exactly the same resolver, cache and package-export policy as ordinary
  // CommonJS require; a second loader would split module identity.
  return makeRequire(path);
}

const api = {createRequire, builtinModules, isBuiltin, _initPaths: initModulePaths};
Object.defineProperty(api, 'globalPaths', {enumerable: true, get: modulePaths});
api.Module = api;
export const Module = api;
export default api;
register('module', api);
