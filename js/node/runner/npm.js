import { fetchBytes } from '../../command-line/lib/http-fetch.js';
import { NpmArchive } from './npm-archive.js';
import { selectVersion, version } from './semver.js';
import { resolvePosix } from './paths.js';
import { textOf } from '../../bytes.js';
import { readonlyFiles, readonlyStat } from './readonly-files.js';
import { NodeError } from '../errors.js';
import { createHash } from './modules/crypto.js';

export function npmSpecifier(specifier) {
  const match = specifier.match(/^npm:((?:@[^/@]+\/)?[^/@]+)(?:@([^/]+))?(?:\/(.*))?$/);
  if (!match) throw new NodeError('ERR_INVALID_MODULE_SPECIFIER', specifier);
  return {name: match[1], range: match[2] || 'latest', sub: match[3] ? './' + match[3] : '.'};
}

function verify(bytes, dist) {
  if (dist.integrity) {
    const hashes = dist.integrity.split(/\s+/).map(token => token.match(/^(sha512|sha256|sha1)-([A-Za-z0-9+/=]+)$/)).filter(Boolean);
    const algorithm = ['sha512', 'sha256', 'sha1'].find(name => hashes.some(hash => hash[1] === name));
    if (!algorithm) throw Error('Unsupported npm integrity digest');
    const digest = createHash(algorithm).update(bytes).digest('base64');
    if (!hashes.some(hash => hash[1] === algorithm && hash[2] === digest)) throw Error('npm tarball integrity mismatch');
  } else if (dist.shasum) {
    if (createHash('sha1').update(bytes).digest('hex') !== dist.shasum) throw Error('npm tarball SHA-1 mismatch');
  } else throw Error('npm registry did not provide a tarball integrity hash');
}

// Each package retains one bounded expanded archive, its directory index and
// parsed manifest. Reading another module never inflates the TAR again.
export class NpmPackages {
  constructor(io, {enabled = false, registry, trace = false, download = fetchBytes} = {}) {
    this.io = io;
    this.enabled = enabled;
    this.registry = (registry || io.environment('NICOTINE_NPM_REGISTRY') || 'https://registry.npmjs.org').replace(/\/$/, '');
    this.trace = trace;
    this.download = download;
    this.packages = new Map();
    this.requests = new Map();
    this.prefix = nicotine.platform === 'windows' ? 'C:/__nicotine_npm__' : '/__nicotine_npm__';
    this.totalBytes = 0;
  }
  normalize(path) {
    if (typeof path !== 'string') return '';
    const text = path.replaceAll('\\', '/');
    if (/^[A-Za-z]:\//.test(text)) return text.slice(0, 2) + resolvePosix('/', text.slice(2));
    return resolvePosix(text.startsWith('/') ? '/' : this.io.cwd().replaceAll('\\', '/'), text);
  }
  owns(path) { const value = this.normalize(path); return value === this.prefix || value.startsWith(this.prefix + '/'); }
  locate(path) {
    const value = this.normalize(path);
    for (const record of this.packages.values()) {
      if (value === record.dir || value.startsWith(record.dir + '/')) return {record, name: value.slice(record.dir.length).replace(/^\//, '')};
    }
    return null;
  }
  fetch(url, options) {
    if (this.trace) this.io.error('npm fetch ' + url);
    return this.download(url, options);
  }
  install(key, url, expected, downloaded) {
    if (this.packages.has(key)) return this.packages.get(key);
    const compressed = downloaded ?? this.fetch(url);
    if (expected) verify(compressed, expected.dist);
    const archive = new NpmArchive(compressed);
    const manifest = archive.manifest;
    if (expected && (manifest.name !== expected.name || manifest.version !== expected.version)) throw Error('npm package identity does not match registry metadata');
    const record = {archive, manifest, dir: this.prefix + '/' + this.packages.size + '/package', url};
    this.packages.set(key, record);
    this.totalBytes += compressed.length;
    if (this.trace) this.io.error('npm loaded ' + (manifest.name || url) + '@' + (manifest.version || '?') + ' (' + compressed.length + ' compressed bytes)');
    return record;
  }
  package(name, range = 'latest') {
    if (!/^(?:@[a-zA-Z0-9._~-]+\/)?[a-zA-Z0-9._~-]+$/.test(name)) throw Error('Invalid npm package name: ' + name);
    if (range.startsWith('npm:')) {
      const alias = npmSpecifier(range);
      if (alias.sub !== '.') throw Error('npm dependency aliases cannot name a subpath');
      return this.package(alias.name, alias.range);
    }
    if (/^https?:\/\//.test(range)) return this.url(range);
    const request = name + '@' + range;
    if (this.requests.has(request)) return this.requests.get(request);
    const endpoint = this.registry + '/' + encodeURIComponent(name);
    let metadata;
    // Exact versions and tags avoid downloading the entire version history.
    if (version(range) || /^[a-zA-Z][\w.-]*$/.test(range)) {
      metadata = JSON.parse(textOf(this.fetch(endpoint + '/' + encodeURIComponent(range))));
    } else {
      const packument = JSON.parse(textOf(this.fetch(endpoint, {accept: 'application/vnd.npm.install-v1+json'})));
      const selected = selectVersion(packument.versions || {}, range);
      if (!selected) throw Error('No npm version satisfies ' + request);
      metadata = packument.versions[selected];
    }
    if (metadata.name !== name || !metadata.version || !metadata.dist?.tarball) throw Error('Invalid npm registry metadata for ' + request);
    const record = this.install(name + '@' + metadata.version, metadata.dist.tarball, metadata);
    this.requests.set(request, record);
    return record;
  }
  url(url, downloaded) {
    if (!/^https?:\/\//.test(url)) throw Error('Unsupported npm tarball URL: ' + url);
    return this.install(url, url, undefined, downloaded);
  }
  dependency(from, name, localManifest) {
    const owner = this.locate(from)?.record;
    if (!owner && !this.enabled) return null;
    const manifest = owner?.manifest || localManifest;
    if (owner && manifest.name === name) return owner;
    const range = manifest?.optionalDependencies?.[name] ?? manifest?.dependencies?.[name] ?? manifest?.peerDependencies?.[name];
    // Missing declarations remain errors; a typo must not silently fetch a
    // different package. Explicit npm: imports can request undeclared packages.
    if (typeof range !== 'string') return null;
    return this.package(name, range);
  }
  report() {
    if (!this.trace || !this.packages.size) return;
    const records = [...this.packages.values()];
    this.io.error('npm startup ' + JSON.stringify({
      packages: records.length,
      compressedBytes: this.totalBytes,
      fileBytesRead: records.reduce((sum, record) => sum + record.archive.readBytes, 0),
      inflatedBytes: records.reduce((sum, record) => sum + record.archive.inflatedBytes, 0),
    }));
  }
  metadata(path) {
    const found = this.locate(path);
    if (!found) return null;
    const {archive} = found.record;
    const directory = archive.directories.has(found.name), file = archive.files.get(found.name);
    return directory || file ? readonlyStat(directory, file?.size || 0) : null;
  }
  bytes(path) {
    const found = this.locate(path);
    if (!found || !found.record.archive.files.has(found.name)) throw new NodeError('ENOENT', path);
    if (this.trace) this.io.error('npm read ' + path);
    return found.record.archive.read(found.name).buffer;
  }
  list(path) {
    if (this.trace) this.io.error('npm list ' + path);
    const found = this.locate(path);
    if (!found?.record.archive.directories.has(found.name)) throw new NodeError('ENOTDIR', path);
    const prefix = found.name ? found.name + '/' : '';
    const {archive} = found.record, names = new Set();
    for (const name of [...archive.files.keys(), ...archive.directories]) {
      if (name.startsWith(prefix) && name !== prefix) names.add(name.slice(prefix.length).split('/')[0]);
    }
    names.delete('');
    return [...names];
  }
  host() {
    return readonlyFiles(this.io, 'npm', this);
  }
}
