import { moduleFilename } from '../../module-path.js';

const NAMES = ['async_hooks', 'buffer', 'crypto', 'dgram', 'dns', 'events', 'http', 'https', 'module', 'net', 'os', 'path', 'process', 'querystring', 'stream', 'string_decoder', 'timers', 'tls', 'url', 'util', 'zlib'];

const modules = moduleFilename(import.meta).replace(/[^/\\]*$/, 'modules/');
export const BUILTIN_FILES = Object.fromEntries(NAMES.map(name =>
  [name, modules + name + '.js']));
BUILTIN_FILES['dns/promises'] = modules + 'dns-promises.js';

// These implementations use the same synchronous cache as application CommonJS.
const commonJS = [
  'assert', 'child_process', 'constants', 'diagnostics_channel', 'fs', 'fs/promises', 'http2',
  'perf_hooks', 'readline', 'sqlite', 'timers/promises', 'tty', 'worker_threads',
];

// Keep internal files distinct from user, npm and URL module paths.
export const builtinSources = new Map();
for (const name of commonJS) {
  const id = 'node:' + name;
  BUILTIN_FILES[name] = 'nicotine-cjs:' + id;
  builtinSources.set(id, modules + name.replace('/', '-') + '.cjs');
}
BUILTIN_FILES['assert/strict'] = BUILTIN_FILES.assert;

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
