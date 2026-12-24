import {wide} from '../text.js';
import {ClipboardState, clipboardBytes, TEXT_LIMIT} from './text.js';
import './image.js';
import './encoded-image.js';
import {decodeClipboardImage} from './decode-win.js';

const CF_UNICODETEXT = 13;

export class Clipboard extends ClipboardState {
  constructor() {
    super();
    this.user = Native.library('user32.dll');
    this.kernel = Native.library('kernel32.dll');
    // EmptyClipboard needs an owning HWND before SetClipboardData can succeed.
    // A message-only STATIC window owns no visible UI or application callbacks.
    this.owner = this.user.ptr.CreateWindowExW(0, wide('STATIC'), wide('Nicotine clipboard'),
      0, 0, 0, 0, 0, -3n, null, null, null);
    if (Native.isNull(this.owner)) throw Error('Cannot create clipboard owner');
  }
  read(callback, force = false) {
    if (this.closed) { callback(null, null); return; }
    const sequence = this.user.u32.GetClipboardSequenceNumber();
    if (!force && this.sequence === sequence) { callback(null, null); return; }
    if (!this.user.OpenClipboard(this.owner)) { callback(Error('Clipboard is busy'), null); return; }
    let text = null, failure = null;
    try {
      if (this.user.IsClipboardFormatAvailable(CF_UNICODETEXT)) {
        const handle = this.user.ptr.GetClipboardData(CF_UNICODETEXT);
        if (Native.isNull(handle)) throw Error('Cannot read clipboard text');
        const size = Number(this.kernel.u64.GlobalSize(handle));
        const pointer = this.kernel.ptr.GlobalLock(handle);
        if (Native.isNull(pointer)) throw Error('Cannot lock clipboard text');
        try {
          // Bound the copy before allocation. UTF-16 needs at most two bytes per
          // UTF-8 byte, plus its terminator. Allocators may pad the original block.
          const length = Math.min(size - size % 2, (TEXT_LIMIT + 1) * 2);
          const words = new Uint16Array(length / 2);
          if (length) this.kernel.void.RtlMoveMemory(words.buffer, pointer, BigInt(length));
          const end = words.indexOf(0);
          if (end < 0) throw Error('Clipboard text is oversized or unterminated');
          const chunks = [];
          for (let offset = 0; offset < end; offset += 8192)
            chunks.push(String.fromCharCode(...words.subarray(offset, Math.min(end, offset + 8192))));
          text = chunks.join('');
          clipboardBytes(text);
        } finally { this.kernel.GlobalUnlock(handle); }
      }
      this.sequence = sequence;
      if (text !== null) this.lastImage = null;
      text = this.result(text, force);
    } catch (error) { failure = error; }
    finally { this.user.CloseClipboard(); }
    callback(failure, text);
  }
  readContent(callback, force = false) {
    if (this.closed) { callback(null, null); return; }
    const sequence = this.user.u32.GetClipboardSequenceNumber();
    if (!force && this.sequence === sequence) { callback(null, null); return; }
    const format = this.user.IsClipboardFormatAvailable(8) ? 8 : this.user.IsClipboardFormatAvailable(17) ? 17 : null;
    if (!format) { this.read(callback, force); return; }
    if (!this.user.OpenClipboard(this.owner)) { callback(Error('Clipboard is busy'), null); return; }
    let image = null, failure = null;
    try {
      const handle = this.user.ptr.GetClipboardData(format);
      if (Native.isNull(handle)) throw Error('Cannot read clipboard image');
      const length = Number(this.kernel.u64.GlobalSize(handle));
      if (length < 40 || length > globalThis.NicotineClipboardImage.MAX_BYTES + 124) throw Error('Clipboard image exceeds limit');
      const pointer = this.kernel.ptr.GlobalLock(handle);
      if (Native.isNull(pointer)) throw Error('Cannot lock clipboard image');
      try {
        const bytes = new Uint8Array(length);
        this.kernel.void.RtlMoveMemory(bytes.buffer, pointer, BigInt(length));
        image = globalThis.NicotineClipboardImage.fromDib(bytes);
      } finally { this.kernel.GlobalUnlock(handle); }
      this.sequence = sequence;
      this.lastText = undefined;
      if (!force && image.pixels === this.lastImage?.pixels && image.width === this.lastImage.width && image.height === this.lastImage.height) image = null;
      else this.lastImage = image;
    } catch (error) { failure = error; }
    finally { this.user.CloseClipboard(); }
    callback(failure, image);
  }
  writeImage(image) {
    if (this.closed) throw Error('Clipboard is closed');
    if (image.format) image = decodeClipboardImage(image,globalThis.NicotineClipboardImage.decode(image));
    const bytes = globalThis.NicotineClipboardImage.dib(image);
    let handle = this.kernel.ptr.GlobalAlloc(0x42, BigInt(bytes.length));
    if (Native.isNull(handle)) throw Error('Cannot allocate clipboard image');
    try {
      const pointer = this.kernel.ptr.GlobalLock(handle);
      if (Native.isNull(pointer)) throw Error('Cannot lock clipboard image');
      try { this.kernel.void.RtlMoveMemory(pointer, bytes.buffer, BigInt(bytes.length)); }
      finally { this.kernel.GlobalUnlock(handle); }
      if (!this.user.OpenClipboard(this.owner)) throw Error('Clipboard is busy');
      try {
        if (!this.user.EmptyClipboard() || Native.isNull(this.user.ptr.SetClipboardData(8, handle))) throw Error('Cannot write clipboard image');
        handle = null; this.lastImage = image; this.lastText = undefined;
        this.sequence = this.user.u32.GetClipboardSequenceNumber();
      } finally { this.user.CloseClipboard(); }
    } finally { if (handle) this.kernel.ptr.GlobalFree(handle); }
    return true;
  }
  write(text) {
    if (this.closed) throw Error('Clipboard is closed');
    clipboardBytes(text);
    const bytes = wide(text);
    let handle = this.kernel.ptr.GlobalAlloc(0x42, BigInt(bytes.byteLength));
    if (Native.isNull(handle)) throw Error('Cannot allocate clipboard text');
    try {
      const pointer = this.kernel.ptr.GlobalLock(handle);
      if (Native.isNull(pointer)) throw Error('Cannot lock clipboard text');
      try { this.kernel.void.RtlMoveMemory(pointer, bytes, BigInt(bytes.byteLength)); }
      finally { this.kernel.GlobalUnlock(handle); }
      if (!this.user.OpenClipboard(this.owner)) throw Error('Clipboard is busy');
      try {
        if (!this.user.EmptyClipboard() || Native.isNull(this.user.ptr.SetClipboardData(CF_UNICODETEXT, handle)))
          throw Error('Cannot write clipboard text');
        handle = null; // SetClipboardData transfers ownership to Windows.
        this.lastText = text;
        this.lastImage = null;
        this.sequence = this.user.u32.GetClipboardSequenceNumber();
      } finally { this.user.CloseClipboard(); }
      return true;
    } finally { if (handle !== null) this.kernel.ptr.GlobalFree(handle); }
  }
  close() {
    if (this.closed) return;
    super.close();
    this.user.DestroyWindow(this.owner);
  }
}
