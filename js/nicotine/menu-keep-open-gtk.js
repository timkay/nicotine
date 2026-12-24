// Handle selected actions before GTK's default menu dismissal.
export function keepMenuOpen(gtk, menu, activate) {
  for (const signal of ['button-release-event', 'key-press-event']) {
    const handler = Native.callback.i32(null, null, null, (_widget, event) => {
      if (signal === 'key-press-event') {
        const key = new Uint32Array(1);
        gtk.gdk_event_get_keyval(event, key.buffer);
        if (![0xff0d, 0xff8d, 0x20].includes(key[0])) return 0;
      }
      const item = gtk.ptr.gtk_menu_shell_get_selected_item(menu);
      return !Native.isNull(item) && activate(item) ? 1 : 0;
    });
    gtk.u64.g_signal_connect_data(menu, signal, handler, null, undefined, 0);
  }
}
