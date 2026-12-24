import { host } from './host.js';
import { fileURLToPath, isAbsolute, isBundlePath, isRelative } from './paths.js';
import { builtinName } from './registry.js';
import { publicSpecifier, resolveSpecifier } from './resolver.js';
import { cjsBridgePath, cjsBridgeSource, stripShebang } from './cjs.js';

function externalBase(base) {
  return typeof base === 'string' && (isAbsolute(base) || base.startsWith('file:') ||
    base.startsWith('nicotine-eval:') || base.startsWith('nicotine-cjs:'));
}

// Package names such as demo-dep also look like safe relative paths. Leave a
// specifier to the archive loader only when it is an actual bundle file.
function bundledFile(name) {
  if (!isBundlePath(name)) return false;
  const files = nicotine.directory()?.files;
  return !!files && Object.hasOwn(files, name);
}

function baseFile(base, fallback) {
  if (!base) return fallback;
  if (base.startsWith('nicotine-cjs:')) return base.slice('nicotine-cjs:'.length);
  if (base.startsWith('nicotine-eval:')) return fallback;
  if (base.startsWith('file:')) return fileURLToPath(base);
  if (isAbsolute(base)) return base;
  return fallback;
}

export function createPolicy(state) {
  function decide(base, name) {
    const from = baseFile(base, state.filename || host().cwd());
    return resolveSpecifier(from, name, 'esm');
  }
  return {
    resolve(base, name) {
      // The generated wrapper must reuse the bridge already loaded by this
      // runner, including loose-source launches outside the repository root.
      if (name === cjsBridgePath) return name;
      if (name === 'nicotine-eval:main' || name.startsWith('nicotine-cjs:')) return name;
      const builtin = name.startsWith('node:') || builtinName(name);
      const absolute = isAbsolute(name) || name.startsWith('file:');
      const relative = isRelative(name);
      if (name.startsWith('#')) return decide(base, name).id;
      if (relative && !externalBase(base)) return undefined;
      if (!relative && !absolute && !builtin && !externalBase(base)) return undefined;
      if (!relative && !absolute && !builtin && bundledFile(name)) return undefined;
      return decide(base, name).id;
    },
    source(name) {
      if (name === 'nicotine-eval:main') return state.source;
      if (name.startsWith('nicotine-cjs:')) return cjsBridgeSource(name);
      if (isAbsolute(name) || name.startsWith('file:')) {
        const path = name.startsWith('file:') ? fileURLToPath(name) : name;
        const text = host().text(path);
        if (path.endsWith('.json')) return 'export default ' + JSON.stringify(JSON.parse(text)) + ';\n';
        return stripShebang(text);
      }
      return undefined;
    },
    isMain(name) { return name === state.mainId; },
    decorate(meta, name) {
      meta.resolve = specifier => publicSpecifier(decide(name, specifier));
    },
  };
}
