import { fetchBytes } from '../../command-line/lib/http-fetch.js';
import { readonlyFiles, readonlyStat } from './readonly-files.js';
import { NodeError } from '../errors.js';
import { URL } from './modules/url.js';
import { dirnamePosix, resolvePosix } from './paths.js';

// Remote application files form a read-only, per-invocation filesystem. The
// existing CJS/ESM resolvers and fs implementation read it just like npm files.
// Nothing is installed on disk, and a new invocation fetches current source.
export class RemoteFiles {
  constructor(io, download = fetchBytes) {
    this.io = io;
    this.download = download;
    this.prefix = nicotine.platform === 'windows' ? 'C:/__nicotine_remote__' : '/__nicotine_remote__';
    this.origins = new Map();
    this.files = new Map();
    this.entries = new Map();
    this.directories = new Set([this.prefix]);
  }
  normalize(path) { return this.io.npm.normalize(path); }
  owns(path) {
    const value = this.normalize(path);
    return value === this.prefix || value.startsWith(this.prefix + '/');
  }
  path(url) {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.host.includes('@'))
      throw new NodeError('ERR_INVALID_URL', url);
    const origin = parsed.protocol + '//' + parsed.host;
    if (!this.origins.has(origin)) this.origins.set(origin, this.prefix + '/' + this.origins.size);
    return this.origins.get(origin) + parsed.pathname + parsed.search;
  }
  url(path) {
    const value = this.normalize(path);
    for (const [origin, root] of this.origins)
      if (value.startsWith(root + '/')) return origin + value.slice(root.length);
    return null;
  }
  relative(from, specifier) {
    const file = this.normalize(from);
    for (const root of this.origins.values()) {
      if (file.startsWith(root + '/'))
        return root + resolvePosix(dirnamePosix(file.slice(root.length)), specifier);
    }
    throw new NodeError('ERR_INVALID_URL', from);
  }
  remember(path, bytes) {
    path = this.normalize(path);
    const value = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    this.files.set(path, value);
    for (let parent = path.slice(0, path.lastIndexOf('/')); this.owns(parent); parent = parent.slice(0, parent.lastIndexOf('/')))
      this.directories.add(parent);
    return path;
  }
  entry(url) {
    if (this.entries.has(url)) return this.entries.get(url);
    let response;
    const bytes = this.download(url, {onResponse: value => { response = value; }});
    const finalURL = response?.url || url;
    const pathname = new URL(finalURL).pathname;
    const script = /\.(?:js|mjs|cjs)$/.test(pathname);
    const archive = /\.(?:tgz|tar\.gz)$/.test(pathname);
    const gzip = bytes[0] === 0x1f && bytes[1] === 0x8b;
    const type = (response?.headers?.['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (archive || (!script && gzip)) {
      this.io.npm.url(url, bytes);
      this.entries.set(url, null);
      return null; // Continue through the existing npm archive entry resolver.
    }
    if (!script && !['application/javascript', 'text/javascript', 'application/ecmascript', 'text/plain'].includes(type))
      throw new NodeError('ERR_UNKNOWN_FILE_EXTENSION', 'Expected JavaScript or an npm tarball: ' + url);
    let path = this.path(finalURL);
    // Extensionless script endpoints are CommonJS unless package.json selects
    // modules. The synthetic suffix never changes the requested URL.
    if (!script) path += '.js';
    else if (new URL(finalURL).search) path += pathname.match(/\.(js|mjs|cjs)$/)[0];
    this.io.npm.enabled = true;
    this.entries.set(url, path);
    return this.remember(path, bytes);
  }
  read(path) {
    path = this.normalize(path);
    if (this.files.has(path)) return this.files.get(path);
    const url = this.url(path);
    if (!url) return null;
    try { return this.files.get(this.remember(path, this.download(url))); }
    catch (error) {
      if (error.message !== 'HTTP 404' && error.message !== 'HTTP 410') throw error;
      this.files.set(path, null);
      return null;
    }
  }
  metadata(path) {
    path = this.normalize(path);
    const directory = this.directories.has(path);
    const bytes = directory ? null : this.read(path);
    if (!directory && bytes === null) return null;
    return readonlyStat(directory, bytes?.length || 0);
  }
  bytes(path) {
    const bytes = this.read(path);
    if (bytes === null) throw new NodeError('ENOENT', path);
    return new Uint8Array(bytes).buffer;
  }
  isDirectory(path) {
    // Checking a URL prefix must not fetch it as a file.
    return this.directories.has(this.normalize(path));
  }
  list(path) {
    throw new NodeError('ENOTSUP', 'Remote directory enumeration is unavailable: ' + path);
  }
  host() {
    return readonlyFiles(this.io, 'remote', this, 'Remote application');
  }
}
