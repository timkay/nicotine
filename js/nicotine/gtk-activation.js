import {visibleFrame} from './window-visibility.js';

// Raising an owner must not strand the modal dialog that is blocking it.
export function modalGtkWindow(window, gtk) {
  const glib = Native.library('libglib-2.0.so.0');
  const list = gtk.ptr.gtk_window_list_toplevels();
  try {
    const children = new Map();
    const count = glib.g_list_length(list);
    for (let i = 0; i < count; i++) {
      const child = glib.ptr.g_list_nth_data(list, i);
      const parent = gtk.ptr.gtk_window_get_transient_for(child);
      if (!Native.isNull(parent) && gtk.gtk_window_get_modal(child) && gtk.gtk_widget_get_visible(child))
        children.set(Native.address(parent), child);
    }
    for (let i = 0; i < count && children.has(Native.address(window)); i++)
      window = children.get(Native.address(window));
    return window;
  } finally { glib.void.g_list_free(list); }
}

// Activation requests arrive from another process and are serviced by a timer,
// outside the original click event. X11 needs a fresh server timestamp rather
// than the existing window's old user time for the focus request.
export function presentGtkWindow(window) {
  const gtk = Native.library('libgtk-3.so.0');
  const gdk = Native.library('libgdk-3.so.0');
  const types = Native.library('libgobject-2.0.so.0');
  window = modalGtkWindow(window, gtk);
  gtk.void.gtk_window_deiconify(window);
  const display = gtk.ptr.gtk_widget_get_display(window);
  const nativeWindow = gtk.ptr.gtk_widget_get_window(window);
  if (nativeWindow && types.str.g_type_name_from_instance(display) === 'GdkX11Display') {
    const frame = new Int32Array(4);
    gtk.void.gtk_window_get_position(window, frame.buffer, Native.pointer(Native.address(frame.buffer) + 4n));
    gtk.void.gtk_window_get_size(window, Native.pointer(Native.address(frame.buffer) + 8n), Native.pointer(Native.address(frame.buffer) + 12n));
    const screens = [];
    for (let i = 0; i < gdk.gdk_display_get_n_monitors(display); i++) {
      const area = new Int32Array(4);
      gdk.void.gdk_monitor_get_geometry(gdk.ptr.gdk_display_get_monitor(display, i), area.buffer);
      screens.push(Array.from(area));
    }
    const recovered = visibleFrame(Array.from(frame), screens);
    if (recovered[0] !== frame[0] || recovered[1] !== frame[1])
      gtk.void.gtk_window_move(window, recovered[0], recovered[1]);
    const timestamp = gdk.u32.gdk_x11_get_server_time(nativeWindow);
    gtk.void.gtk_window_present_with_time(window, timestamp | 0);
  } else {
    gtk.void.gtk_window_present(window);
  }
}
