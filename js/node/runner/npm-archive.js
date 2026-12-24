import { visitGzip } from '../../command-line/lib/gzip-format.js';
import { TarReader } from '../../command-line/lib/tar-reader.js';
import { safeName } from '../../command-line/lib/archive-files.js';
import { joinBytes, textOf } from '../../bytes.js';

function checkSize(size, extension) {
  if (size > 256 * 1024 * 1024) throw Error('npm archive member exceeds 256 MiB');
  if (extension && (!size || size > 1024 * 1024)) throw Error('Invalid TAR extension size');
}

export class NpmArchive {
  constructor(compressed) {
    this.files = new Map();
    this.directories = new Set(['']);
    this.readBytes = this.inflatedBytes = 0;
    let prefix;
    const reader = new TarReader((rawName, size, type) => {
      const path = safeName(rawName);
      const slash = path.indexOf('/');
      const root = slash < 0 ? path : path.slice(0, slash);
      prefix ??= root;
      if (root !== prefix) throw Error('npm tarball must have a single package directory');
      const name = slash < 0 ? '' : path.slice(slash + 1);
      if (type === 53) {
        if (this.files.has(name)) throw Error('npm archive file used as directory: ' + name);
        this.directories.add(name); return;
      }
      if (type !== 0 && type !== 48) throw Error('Unsupported npm archive entry type: ' + type);
      if (!name || this.files.has(name) || this.directories.has(name)) throw Error('Duplicate or invalid npm archive file: ' + name);
      const parts = name.split('/');
      parts.pop();
      while (parts.length) {
        const directory = parts.join('/');
        if (this.files.has(directory)) throw Error('npm archive file used as directory: ' + directory);
        this.directories.add(directory); parts.pop();
      }
      const chunks = [];
      this.files.set(name, {size, chunks});
      return chunks;
    }, {checkSize});
    visitGzip(compressed, chunk => {
      this.inflatedBytes += chunk.length;
      reader.push(chunk, true);
    }, 512 * 1024 * 1024);
    reader.finish();
    this.manifest = JSON.parse(textOf(this.read('package.json')));
  }
  read(name) {
    const entry = this.files.get(name);
    if (!entry) throw Error('npm archive file not found: ' + name);
    this.readBytes += entry.size;
    return joinBytes(entry.chunks, entry.size);
  }
}
