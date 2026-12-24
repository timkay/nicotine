import { NodeError } from '../errors.js';
import { host } from './host.js';
import { BUILTIN_FILES, builtinName } from './registry.js';
import { dirnamePosix, dirnameWin32, fileURLToPath, isAbsolute, isRelative, joinPosix, pathToFileURL, resolvePosix } from './paths.js';
import { npmSpecifier } from './npm.js';
import { modulePaths } from './module-paths.js';

const CONDITIONS = {esm: ['node', 'import', 'default'], cjs: ['node', 'require', 'default']};
const RESERVED = new Set('break case catch class const continue debugger default delete do else export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield enum await let static implements package protected interface private public'.split(' '));

export function isExportName(name) {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) && !RESERVED.has(name);
}

function directory(file) {
  return nicotine.platform === 'windows' ? dirnameWin32(file) : dirnamePosix(file);
}

function join(dir, name) {
  if (nicotine.platform === 'windows') return (dir.replace(/[\\/]$/, '') + '\\' + name).replaceAll('/', '\\');
  return joinPosix(dir, name);
}

function resolveFrom(dir, specifier) {
  if (isAbsolute(specifier)) return specifier;
  if (nicotine.platform === 'windows') {
    const base = dir.replaceAll('\\', '/');
    const text = specifier.replaceAll('\\', '/');
    const path = text.startsWith('/') || /^[A-Za-z]:\//.test(text) ? text : base.replace(/\/$/, '') + '/' + text;
    return path.replaceAll('/', '\\');
  }
  return resolvePosix(dir, specifier);
}

function readJSON(file) {
  const found = host().npm?.locate(file);
  if (found?.name === 'package.json') return found.record.manifest;
  try { return JSON.parse(host().text(file)); }
  catch (error) { throw new NodeError('ERR_INVALID_PACKAGE_CONFIG', file + ': ' + error.message); }
}

function exists(file) {
  try { return host().exists(file); }
  catch { return false; }
}

function isDirectory(file) {
  try { return host().isDirectory(file); }
  catch { return false; }
}

const mountedScopes = new WeakMap();

function scopeOwner(start) {
  if (!isAbsolute(start)) return;
  const io = host();
  if (io.bundle?.owns(start)) return io.bundle;
  if (io.npm?.owns(start)) return io.npm;
}

function findScope(start, scopes) {
  let dir = start;
  for (;;) {
    const known = scopes?.get(dir);
    if (known) return known;
    const manifest = join(dir, 'package.json');
    if (exists(manifest) && !isDirectory(manifest)) return {dir, json: readJSON(manifest)};
    const parent = directory(dir);
    if (host().remote?.owns(dir) && !host().remote.owns(parent)) return null;
    if (parent === dir) return null;
    dir = parent;
  }
}

export function nearestPackage(start) {
  const owner = scopeOwner(start);
  let scopes = owner && mountedScopes.get(owner);
  const known = scopes?.get(start);
  if (known) return known;

  const found = findScope(start, scopes);
  if (!found || !owner?.owns(found.dir)) return found;
  // Only retain actual directories in this immutable file table. Arbitrary
  // createRequire paths, mutable ancestors, and missing manifests stay live.
  const path = owner.normalize(start);
  if (start !== path && !(nicotine.platform === 'windows' && start === path.replaceAll('/', '\\'))) return found;
  if (!owner.metadata(start)?.directory) return found;
  if (!scopes) {
    scopes = new Map();
    mountedScopes.set(owner, scopes);
  }
  // Descendants share the parsed manifest even when they start in different directories.
  scopes.set(found.dir, found);
  scopes.set(start, found);
  return found;
}

function applyConditions(value, conditions) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = applyConditions(item, conditions);
      if (found) return found;
    }
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  if (Object.keys(value).some(key => key.startsWith('.'))) return null;
  for (const key of Object.keys(value)) {
    if (!conditions.includes(key) || value[key] == null) continue;
    const found = applyConditions(value[key], conditions);
    if (found) return found;
  }
  return null;
}

function matchMap(map, key, conditions) {
  if (typeof map === 'string' || Array.isArray(map)) return key === '.' ? applyConditions(map, conditions) : null;
  if (!map || typeof map !== 'object') return null;
  const keys = Object.keys(map);
  if (!keys.some(item => item.startsWith('.') || item.startsWith('#'))) return key === '.' ? applyConditions(map, conditions) : null;
  if (Object.hasOwn(map, key)) return applyConditions(map[key], conditions);
  for (const pattern of keys) {
    const star = pattern.indexOf('*');
    if (star < 0) continue;
    const prefix = pattern.slice(0, star), suffix = pattern.slice(star + 1);
    if (!key.startsWith(prefix) || !key.endsWith(suffix)) continue;
    const captured = key.slice(prefix.length, key.length - suffix.length);
    if (captured.split('/').includes('..') || captured.startsWith('/')) continue;
    const target = applyConditions(map[pattern], conditions);
    if (typeof target === 'string') return target.replace('*', captured);
  }
  return null;
}

function insidePackage(dir, target) {
  if (typeof target !== 'string' || !target.startsWith('./'))
    throw new NodeError('ERR_INVALID_PACKAGE_TARGET', String(target));
  const parts = [];
  for (const part of target.slice(2).split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) throw new NodeError('ERR_INVALID_PACKAGE_TARGET', target);
      parts.pop();
    } else parts.push(part);
  }
  return join(dir, parts.join('/'));
}

function real(file) {
  try { return host().realpath(file); }
  catch { throw new NodeError('ERR_MODULE_NOT_FOUND', "Cannot find module '" + file + "'"); }
}

function identify(file, knownFile = false) {
  if (file.endsWith('.node')) throw new NodeError('ERR_DLOPEN_FAILED', 'native addons are not supported: ' + file);
  if (!knownFile && (!exists(file) || isDirectory(file))) throw new NodeError('ERR_MODULE_NOT_FOUND', "Cannot find module '" + file + "'");
  const path = real(file);
  if (file.endsWith('.mjs')) return {kind: 'esm', id: path, path};
  if (file.endsWith('.cjs')) return {kind: 'cjs', id: 'nicotine-cjs:' + path, path};
  if (file.endsWith('.json')) return {kind: 'json', id: path, path};
  if (file.endsWith('.js')) {
    const pkg = nearestPackage(directory(file));
    if (pkg?.json.type === 'module') return {kind: 'esm', id: path, path};
    return {kind: 'cjs', id: 'nicotine-cjs:' + path, path};
  }
  if (!/\.[^./\\]+$/.test(file)) return {kind: 'cjs', id: 'nicotine-cjs:' + path, path};
  throw new NodeError('ERR_UNKNOWN_FILE_EXTENSION', file);
}

function resolveExistingEsm(file) {
  if (exists(file) && isDirectory(file)) throw new NodeError('ERR_UNSUPPORTED_DIR_IMPORT', file);
  return identify(file);
}

function resolveExistingCjs(file, seen = new Set()) {
  if (seen.has(file)) throw new NodeError('ERR_MODULE_NOT_FOUND', 'Circular package main: ' + file);
  seen.add(file);
  const candidates = [file, file + '.js', file + '.json', file + '.node'];
  for (const candidate of candidates) {
    if (exists(candidate) && !isDirectory(candidate)) return identify(candidate, true);
  }
  if (isDirectory(file) || (host().remote?.owns(file) && exists(join(file, 'package.json')))) {
    const manifest = join(file, 'package.json');
    if (exists(manifest)) {
      const main = readJSON(manifest).main;
      if (typeof main === 'string' && main && main !== '.' && main !== './') {
        try { return resolveExistingCjs(resolveFrom(file, main), seen); }
        catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; }
      }
    }
  }
  for (const candidate of [join(file, 'index.js'), join(file, 'index.json'), join(file, 'index.node')]) {
    if (exists(candidate) && !isDirectory(candidate)) return identify(candidate, true);
  }
  throw new NodeError('ERR_MODULE_NOT_FOUND', "Cannot find module '" + file + "'");
}

export function resolveScriptEntry(file) { return resolveExistingCjs(file); }

function packageParts(specifier) {
  const parts = specifier.split('/');
  if (specifier.startsWith('@')) {
    if (parts.length < 2 || !parts[1]) throw new NodeError('ERR_INVALID_MODULE_SPECIFIER', specifier);
    return {name: parts[0] + '/' + parts[1], sub: parts.length > 2 ? './' + parts.slice(2).join('/') : '.'};
  }
  return {name: parts[0], sub: parts.length > 1 ? './' + parts.slice(1).join('/') : '.'};
}

function resolvePackageTarget(dir, json, sub, mode, name) {
  const conditions = CONDITIONS[mode];
  if (json.exports !== undefined) {
    const target = matchMap(json.exports, sub, conditions);
    if (!target) throw new NodeError('ERR_PACKAGE_PATH_NOT_EXPORTED', "Package '" + name + "' does not export '" + sub + "'");
    const file = insidePackage(dir, target);
    return mode === 'cjs' ? resolveExistingCjs(file) : resolveExistingEsm(file);
  }
  if (sub !== '.') {
    const file = insidePackage(dir, sub);
    return mode === 'cjs' ? resolveExistingCjs(file) : resolveExistingEsm(file);
  }
  if (typeof json.main === 'string' && json.main) {
    const main = json.main.startsWith('./') ? json.main : './' + json.main.replace(/^\//, '');
    const file = insidePackage(dir, main);
    // Legacy main fields permit extension/index lookup even for ESM import.
    // Explicit exports and subpaths above keep their strict ESM resolution.
    return resolveExistingCjs(file);
  }
  return resolveExistingCjs(join(dir, 'index.js'));
}

function resolvePackage(startDir, specifier, mode) {
  const {name, sub} = packageParts(specifier);
  let dir = startDir;
  for (;;) {
    const candidate = join(join(dir, 'node_modules'), name);
    const manifest = join(candidate, 'package.json');
    if (exists(manifest) && !isDirectory(manifest))
      return resolvePackageTarget(candidate, readJSON(manifest), sub, mode, name);
    const parent = directory(dir);
    if (host().remote?.owns(dir) && !host().remote.owns(parent)) break;
    if (parent === dir) break;
    dir = parent;
  }
  if (mode === 'cjs') {
    for (const root of modulePaths()) {
      const candidate = join(root, name);
      const manifest = join(candidate, 'package.json');
      if (exists(manifest) && !isDirectory(manifest))
        return resolvePackageTarget(candidate, readJSON(manifest), sub, mode, name);
      try { return resolveExistingCjs(sub === '.' ? candidate : join(candidate, sub.slice(2))); }
      catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; }
    }
  }
  const remote = host().npm?.dependency(startDir, name, nearestPackage(startDir)?.json);
  if (remote) return resolvePackageTarget(remote.dir, remote.manifest, sub, mode, name);
  throw new NodeError('ERR_MODULE_NOT_FOUND', "Cannot find package '" + specifier + "'");
}

function remotePackage(specifier) {
  const packages = host().npm;
  if (!packages) throw new NodeError('ERR_MODULE_NOT_FOUND', 'npm loader is unavailable');
  if (/^https?:\/\//.test(specifier)) return {record: packages.url(specifier), sub: '.'};
  const {name, range, sub} = npmSpecifier(specifier);
  return {record: packages.package(name, range), sub};
}

export function resolveNpmEntry(specifier) {
  const hash = specifier.indexOf('#');
  const packageSpecifier = hash < 0 ? specifier : specifier.slice(0, hash);
  let filename;
  if (hash >= 0) {
    try { filename = decodeURIComponent(specifier.slice(hash + 1)); }
    catch { throw new NodeError('ERR_INVALID_MODULE_SPECIFIER', 'Invalid encoded package filename'); }
    if (!filename || filename.startsWith('/') || /[\\\0]/.test(filename) || /^[A-Za-z]:/.test(filename))
      throw new NodeError('ERR_INVALID_MODULE_SPECIFIER', 'Expected a relative package filename');
    // Validate traversal before fetching. The fragment is never sent over HTTP.
    insidePackage('/package', './' + filename);
  }
  const {record, sub} = remotePackage(packageSpecifier);
  // A command-line filename is an entry script, not a package subpath import.
  // Only this explicit entry bypasses exports; its imports use normal rules.
  if (filename !== undefined) return identify(insidePackage(record.dir, './' + filename));
  const bin = record.manifest.bin;
  if (sub === '.' && bin) {
    const target = typeof bin === 'string' ? bin : bin[record.manifest.name?.split('/').at(-1)] ||
      (Object.keys(bin).length === 1 ? Object.values(bin)[0] : null);
    if (!target) throw Error('npm package has multiple commands; specify an explicit package file');
    return resolveExistingCjs(insidePackage(record.dir, target.startsWith('./') ? target : './' + target));
  }
  return resolvePackageTarget(record.dir, record.manifest, sub, 'esm', record.manifest.name);
}

function resolveImport(fromFile, specifier, mode) {
  const pkg = nearestPackage(directory(fromFile));
  if (!pkg?.json.imports) throw new NodeError('ERR_PACKAGE_IMPORT_NOT_DEFINED', specifier);
  const target = matchMap(pkg.json.imports, specifier, CONDITIONS[mode]);
  if (!target) throw new NodeError('ERR_PACKAGE_IMPORT_NOT_DEFINED', specifier);
  if (target.startsWith('./') || target.startsWith('../')) {
    const file = resolveFrom(pkg.dir, target);
    return mode === 'cjs' ? resolveExistingCjs(file) : resolveExistingEsm(file);
  }
  return resolvePackage(pkg.dir, target, mode);
}

export function resolveSpecifier(fromFile, specifier, mode = 'esm') {
  if (specifier === 'nicotine-eval:main' || String(specifier).startsWith('nicotine-cjs:'))
    return {kind: 'synthetic', id: specifier};
  const builtin = builtinName(specifier);
  if (builtin === false) throw new NodeError('ERR_UNKNOWN_BUILTIN_MODULE', 'No such built-in module: ' + specifier);
  if (builtin) return {kind: 'builtin', builtin, id: BUILTIN_FILES[builtin]};
  if (/^https?:\/\//.test(specifier) && !specifier.includes('#') && host().remote) {
    const file = host().remote.entry(specifier);
    if (file) return mode === 'cjs' ? resolveExistingCjs(file) : resolveExistingEsm(file);
  }
  if (specifier.startsWith('npm:') || /^https?:\/\//.test(specifier)) {
    const {record, sub} = remotePackage(specifier);
    return resolvePackageTarget(record.dir, record.manifest, sub, mode, record.manifest.name);
  }
  if (specifier.startsWith('#')) return resolveImport(fromFile, specifier, mode);
  if (isRelative(specifier) && host().remote?.owns(fromFile)) {
    const file = host().remote.relative(fromFile, specifier);
    return mode === 'cjs' ? resolveExistingCjs(file) : resolveExistingEsm(file);
  }
  if (mode === 'esm' && specifier.startsWith('file:'))
    return resolveExistingEsm(fileURLToPath(specifier));
  if (isRelative(specifier) || isAbsolute(specifier)) {
    const file = isAbsolute(specifier) ? specifier : resolveFrom(directory(fromFile), specifier);
    return mode === 'cjs' ? resolveExistingCjs(file) : resolveExistingEsm(file);
  }
  return resolvePackage(directory(fromFile || host().cwd()), specifier, mode);
}

export function publicSpecifier(resolved) {
  if (resolved.builtin) return 'node:' + resolved.builtin;
  if (resolved.path) return pathToFileURL(resolved.path);
  return resolved.id;
}
