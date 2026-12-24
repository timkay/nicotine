import { base64 } from '../base64.js';

// WebKitGTK exposes no image files in a paste event's clipboardData. A page
// may post 'nicotine-clipboard:image'; the host reads image/png from the GTK
// clipboard and hands it back as base64 to window.__nicotineClipboardImage.
export function receiveClipboardImage(app, text) {
  if (text !== 'nicotine-clipboard:image') return false;
  const gtk = Native.library('libgtk-3.so.0'), gdk = Native.library('libgdk-3.so.0');
  const clipboard = gtk.ptr.gtk_clipboard_get(gdk.ptr.gdk_atom_intern('CLIPBOARD', 0));
  const selection = gtk.ptr.gtk_clipboard_wait_for_contents(clipboard, gdk.ptr.gdk_atom_intern('image/png', 0));
  if (Native.isNull(selection)) return true;
  try {
    const length = gtk.gtk_selection_data_get_length(selection);
    if (length <= 0) return true;
    const png = new ArrayBuffer(length);
    app.libc.ptr.memcpy(png, gtk.ptr.gtk_selection_data_get_data(selection), BigInt(length));
    app.evaluate(`window.__nicotineClipboardImage?.(${JSON.stringify(base64(png))})`);
  } finally { gtk.void.gtk_selection_data_free(selection); }
  return true;
}
