import {utf8} from '../text.js';
import {ClipboardState, clipboardBytes, TEXT_LIMIT} from './text.js';
import './image.js';
import './encoded-image.js';
import {WaylandText} from './wayland-text.js';

// The process that owns the clipboard must initialize GTK first.
export class Clipboard extends ClipboardState {
  constructor() {
    super();
    this.gtk = Native.library('libgtk-3.so.0');
    this.gdk = Native.library('libgdk-3.so.0');
    this.objects = Native.library('libgobject-2.0.so.0');
    this.libc = Native.library('libc.so.6');
    if (this.libc.str.getenv('WAYLAND_DISPLAY') && this.libc.str.getenv('HYPRLAND_INSTANCE_SIGNATURE'))
      this.waylandText = new WaylandText();
    this.pixbuf = Native.library('libgdk_pixbuf-2.0.so.0');
    this.board = this.gtk.ptr.gtk_clipboard_get(this.gdk.ptr.gdk_atom_intern('CLIPBOARD', 0));
    this.generation = 0;
    this.ownerChanged = Native.callback.void(null, null, null, () => { this.generation++; });
    this.signal = this.objects.u64.g_signal_connect_data(this.board, 'owner-change', this.ownerChanged, null, undefined, 0);
    this.received = Native.callback.void(null, null, null, (_board, pointer) => {
      const pending = this.pending;
      this.pending = null;
      if (this.closed || !pending) return;
      let text = null, failure = null;
      try {
        if (!Native.isNull(pointer)) {
          const length = Number(this.libc.u64.strnlen(pointer, BigInt(TEXT_LIMIT + 1)));
          if (length > TEXT_LIMIT) throw Error('Clipboard text exceeds one MiB');
          const bytes = new ArrayBuffer(length);
          if (length) this.libc.ptr.memcpy(bytes, pointer, BigInt(length));
          text = utf8(bytes);
          clipboardBytes(text);
        }
        this.readGeneration = pending.generation;
        if (text !== null) this.lastImage = null;
        text = this.result(text, pending.force);
      } catch (error) { failure = error; }
      pending.callback(failure, text);
    });
    this.imageReceived = Native.callback.void(null, null, null, (_board, pointer) => {
      const pending = this.pending;
      this.pending = null;
      if (this.closed || !pending) return;
      if (Native.isNull(pointer)) { this.read(pending.callback, pending.force); return; }
      let image = null, failure = null;
      try {
        const width = this.pixbuf.gdk_pixbuf_get_width(pointer), height = this.pixbuf.gdk_pixbuf_get_height(pointer);
        const channels = this.pixbuf.gdk_pixbuf_get_n_channels(pointer), stride = this.pixbuf.gdk_pixbuf_get_rowstride(pointer);
        const helper = globalThis.NicotineClipboardImage;
        if (!helper.size(width, height) || ![3, 4].includes(channels) ||
            this.pixbuf.gdk_pixbuf_get_bits_per_sample(pointer) !== 8 || stride < width * channels) throw Error('Unsupported clipboard image');
        if (pending.encoded) {
          const output = new BigUint64Array(1), length = new BigUint64Array(1);
          if (!this.pixbuf.gdk_pixbuf_save_to_bufferv(pointer,output.buffer,length.buffer,'png',null,null,null))
            throw Error('Cannot encode clipboard image');
          const glib = Native.library('libglib-2.0.so.0');
          try {
            if (!length[0] || length[0] > BigInt(helper.MAX_BYTES)) throw Error('Clipboard image exceeds limit');
            const bytes = new Uint8Array(Number(length[0]));
            this.libc.ptr.memcpy(bytes.buffer,Native.pointer(output[0]),length[0]);
            image = helper.encoded('png',bytes);
          } finally { if (output[0]) glib.void.g_free(Native.pointer(output[0])); }
        } else {
          const pixels = new Uint8Array(width * height * 4), row = new Uint8Array(width * channels);
          const source = Native.address(this.pixbuf.ptr.gdk_pixbuf_get_pixels(pointer));
          for (let y = 0; y < height; y++) {
            this.libc.ptr.memcpy(row.buffer, Native.pointer(source + BigInt(y * stride)), BigInt(row.length));
            for (let x = 0; x < width; x++) {
              const target = (y * width + x) * 4;
              pixels[target] = row[x * channels]; pixels[target + 1] = row[x * channels + 1];
              pixels[target + 2] = row[x * channels + 2]; pixels[target + 3] = channels === 4 ? row[x * channels + 3] : 255;
            }
          }
          image = helper.image(width, height, pixels);
        }
        this.lastText = undefined;
        this.readGeneration = pending.generation;
        if (!pending.force && image.pixels === this.lastImage?.pixels && width === this.lastImage.width && height === this.lastImage.height) image = null;
        else this.lastImage = image;
      } catch (error) { failure = error; }
      pending.callback(failure, image);
    });
  }
  read(callback, force = false) {
    if (this.waylandText) {
      this.waylandText.read((error, text) => {
        if (this.closed) return;
        if (!error && text !== null) this.lastImage = null;
        callback(error, error ? null : this.result(text, force));
      });
      return;
    }
    if (this.closed || this.pending || (!force && this.readGeneration === this.generation)) {
      callback(null, null); return;
    }
    this.pending = {callback, force, generation:this.generation};
    this.gtk.void.gtk_clipboard_request_text(this.board, this.received, null);
  }
  readContent(callback, force = false, encoded = false) {
    if (this.closed || this.pending || (!force && this.readGeneration === this.generation)) { callback(null, null); return; }
    // A new viewer needs a snapshot even when the clipboard owner has not
    // changed. Reuse the image already prepared in the requested format.
    if (force && this.readGeneration === this.generation && this.lastImage &&
        Boolean(this.lastImage.format) === encoded) {
      callback(null, this.lastImage);
      return;
    }
    this.pending = {callback, force, encoded, generation:this.generation};
    this.gtk.void.gtk_clipboard_request_image(this.board, this.imageReceived, null);
  }
  writeImage(image) {
    if (this.closed) throw Error('Clipboard is closed');
    const pixels = globalThis.NicotineClipboardImage.decode(image);
    if (image.format) {
      const helper = globalThis.NicotineClipboardImage;
      const [width,height] = helper.dimensions(image.format,pixels);
      if (!helper.size(width,height) || width !== image.width || height !== image.height) throw Error('Invalid clipboard image dimensions');
      const loader = this.pixbuf.ptr.gdk_pixbuf_loader_new();
      if (Native.isNull(loader)) throw Error('Cannot create clipboard decoder');
      try {
        if (!this.pixbuf.gdk_pixbuf_loader_write(loader,pixels.buffer,BigInt(pixels.length),null) ||
            !this.pixbuf.gdk_pixbuf_loader_close(loader,null)) throw Error('Cannot decode clipboard image');
        const pixbuf = this.pixbuf.ptr.gdk_pixbuf_loader_get_pixbuf(loader);
        if (Native.isNull(pixbuf) || this.pixbuf.gdk_pixbuf_get_width(pixbuf) !== width ||
            this.pixbuf.gdk_pixbuf_get_height(pixbuf) !== height) throw Error('Invalid clipboard image dimensions');
        this.gtk.void.gtk_clipboard_set_image(this.board,pixbuf);
        this.lastImage = image; this.lastText = undefined;
        this.readGeneration = this.generation;
        return true;
      } finally { this.objects.void.g_object_unref(loader); }
    }
    const pixbuf = this.pixbuf.ptr.gdk_pixbuf_new(0, 1, 8, image.width, image.height);
    if (Native.isNull(pixbuf)) throw Error('Cannot allocate clipboard image');
    try {
      const stride = this.pixbuf.gdk_pixbuf_get_rowstride(pixbuf);
      const destination = Native.address(this.pixbuf.ptr.gdk_pixbuf_get_pixels(pixbuf));
      for (let y = 0; y < image.height; y++) {
        const row = pixels.slice(y * image.width * 4, (y + 1) * image.width * 4);
        this.libc.ptr.memcpy(Native.pointer(destination + BigInt(y * stride)), row.buffer, BigInt(row.length));
      }
      this.gtk.void.gtk_clipboard_set_image(this.board, pixbuf);
      this.lastImage = image; this.lastText = undefined;
    } finally { this.objects.void.g_object_unref(pixbuf); }
    return true;
  }
  write(text) {
    if (this.closed) throw Error('Clipboard is closed');
    const bytes = clipboardBytes(text);
    this.gtk.void.gtk_clipboard_set_text(this.board, text, bytes.byteLength);
    this.lastText = text;
    this.lastImage = null;
    return true;
  }
  close() {
    if (this.closed) return;
    super.close();
    this.waylandText?.close();
    this.objects.void.g_signal_handler_disconnect(this.board, this.signal);
    // GTK owns an outstanding request until received() runs. Its native thunk
    // remains retained here; do not release callback memory while GTK holds it.
  }
}
