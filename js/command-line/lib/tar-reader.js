import { joinBytes } from '../../bytes.js';
import { headerChecksum, text, number, parsePax } from './tar-format.js';

// Feed complete buffers or successive inflater windows. A member callback
// returns an array to retain its contents, or nothing to skip the body.
export class TarReader {
  constructor(openMember, options = {}) {
    this.openMember = openMember;
    this.options = options;
    this.header = new Uint8Array(512);
    this.filled = this.skip = this.remaining = 0;
    this.pending = {};
    this.global = {};
  }

  finishExtension() {
    const contents = this.parts.length === 1 ? this.parts[0] : joinBytes(this.parts);
    const {decodeName} = this.options;
    if (this.type === 76) this.pending.path = text(contents, decodeName);
    else if (this.type === 75) this.pending.linkpath = text(contents, decodeName);
    else Object.assign(this.type === 103 ? this.global : this.pending, parsePax(contents, decodeName));
    this.parts = null;
  }

  beginMember(header) {
    if (header.every(byte => byte === 0)) { this.done = true; return; }
    if (headerChecksum(header) !== number(header.subarray(148, 156)))
      throw Error(this.options.checksumError ?? 'TAR header checksum mismatch');
    const declaredSize = number(header.subarray(124, 136));
    this.type = header[156];
    // Some writers stored the link target length here. Symlink targets are
    // stored in the header's link-name field and do not occupy data blocks.
    const size = this.type === 50 ? 0 : declaredSize;
    this.extension = this.type === 120 || this.type === 103 || this.type === 76 || this.type === 75;
    this.options.checkSize?.(size, this.extension);
    this.skip = Math.ceil(size / 512) * 512;
    this.remaining = size;
    if (this.extension) {
      this.parts = [];
      if (!size) this.finishExtension();
      return;
    }
    const attributes = {...this.global, ...this.pending};
    this.pending = {};
    // GNU/PAX long names replace the fixed fields, which can end mid-character.
    let name = attributes.path;
    if (name === undefined) {
      // GNU headers use the USTAR prefix field for timestamps and other metadata.
      const gnu = text(header.subarray(257, 263)) === 'ustar ';
      const {decodeName} = this.options;
      const prefix = gnu ? '' : text(header.subarray(345, 500), decodeName);
      name = (prefix ? prefix + '/' : '') + text(header.subarray(0, 100), decodeName);
    }
    if (attributes.size !== undefined && Number(attributes.size) !== size)
      throw Error(this.options.sizeError ?? 'TAR size override is unsupported');
    this.parts = this.openMember(name, size, this.type, header, attributes.linkpath, attributes.mtime);
  }

  push(bytes, reusable = false) {
    let at = 0;
    while (at < bytes.length && !this.done) {
      if (this.skip) {
        const count = Math.min(this.skip, bytes.length - at);
        const dataLength = Math.min(count, this.remaining);
        if (dataLength && this.parts) {
          const part = bytes.subarray(at, at + dataLength);
          this.parts.push(reusable ? part.slice() : part);
        }
        this.remaining -= dataLength;
        this.skip -= count;
        at += count;
        if (!this.skip && this.extension) this.finishExtension();
        continue;
      }
      const count = Math.min(512 - this.filled, bytes.length - at);
      this.header.set(bytes.subarray(at, at + count), this.filled);
      this.filled += count;
      at += count;
      if (this.filled === 512) {
        this.filled = 0;
        this.beginMember(this.header);
      }
    }
  }

  finish() {
    if (this.done) return;
    // Some archives end after a complete member's padding without a zero block.
    if (this.options.allowMissingEndMarker && this.type !== undefined &&
        !this.extension && !this.skip && !this.filled) return;
    if (this.remaining && this.options.shortMemberError) throw Error(this.options.shortMemberError);
    throw Error(this.options.missingEndError ?? 'Truncated TAR archive');
  }
}
