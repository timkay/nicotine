import { moduleFilename } from '../../module-path.js';

const NAMES = ['assert', 'async_hooks', 'buffer', 'child_process', 'constants', 'crypto', 'dgram', 'diagnostics_channel', 'dns', 'events', 'fs', 'http', 'http2', 'https', 'module', 'net', 'os', 'path', 'process', 'querystring', 'readline', 'sqlite', 'stream', 'string_decoder', 'timers', 'tls', 'tty', 'url', 'util', 'worker_threads', 'zlib'];

const modules = moduleFilename(import.meta).replace(/[^/\\]*$/, 'modules/');
export const BUILTIN_FILES = Object.fromEntries(NAMES.map(name =>
  [name, modules + name + '.js']));
BUILTIN_FILES['fs/promises'] = modules + 'fs-promises.js';
BUILTIN_FILES['timers/promises'] = modules + 'timers-promises.js';
BUILTIN_FILES['dns/promises'] = modules + 'dns-promises.js';
BUILTIN_FILES['assert/strict'] = modules + 'assert.js';
BUILTIN_FILES.perf_hooks = modules + 'perf_hooks.js';

const values = new Map();

export function register(name, value) { values.set(name, value); }

export function builtin(name) { return values.get(name); }

// `false` is an explicit node: name this runtime does not ship.
export function builtinName(specifier) {
  if (typeof specifier !== 'string') return null;
  const name = specifier.startsWith('node:') ? specifier.slice(5) : specifier;
  if (name === 'sqlite' && !specifier.startsWith('node:')) return null;
  if (Object.hasOwn(BUILTIN_FILES, name)) return name;
  return specifier.startsWith('node:') ? false : null;
}
