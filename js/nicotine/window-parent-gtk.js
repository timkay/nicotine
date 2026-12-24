// Cross-process transient parenting uses the compositor's exported surface,
// never another process's GtkWindow pointer. Keep the export for the parent's
// lifetime so multiple Settings companions can share it.
export function installGtkWindowParent(app, window) {
  const gtk = Native.library('libgtk-3.so.0');
  const gdk = Native.library('libgdk-3.so.0');
  const gobject = Native.library('libgobject-2.0.so.0');
  const display = gtk.ptr.gtk_widget_get_display(window);
  const wayland = gobject.str.g_type_name_from_instance(display).includes('Wayland');
  let exported = null, exporting = false, pending = [];
  let callback = null;
  app.withWindowParent = launch => {
    if (exported) return launch(exported);
    const surface = gtk.ptr.gtk_widget_get_window(window);
    if (Native.isNull(surface)) return launch(null);
    if (!wayland) return launch('x11:' + gdk.u64.gdk_x11_window_get_xid(surface));
    pending.push(launch);
    if (exporting) return;
    exporting = true;
    callback = Native.callback.void(null, '', null, app.guarded((_surface, handle) => {
      exported = 'wayland:' + handle;
      const launches = pending;
      pending = [];
      for (const ready of launches) ready(exported);
    }));
    if (!gdk.gdk_wayland_window_export_handle(surface, callback, null, undefined)) {
      exporting = false;
      const launches = pending;
      pending = [];
      for (const ready of launches) ready(null);
    }
  };
  app.setWindowParent = parentHandle => {
    if (!parentHandle) return;
    gtk.void.gtk_widget_realize(window);
    const surface = gtk.ptr.gtk_widget_get_window(window);
    if (wayland && parentHandle.startsWith('wayland:')) {
      app.check(gdk.gdk_wayland_window_set_transient_for_exported(surface, parentHandle.slice(8)),
        'Cannot attach Settings to its launching window.');
    } else if (!wayland && parentHandle.startsWith('x11:')) {
      const parent = gdk.ptr.gdk_x11_window_foreign_new_for_display(display, BigInt(parentHandle.slice(4)));
      if (!Native.isNull(parent)) {
        gdk.void.gdk_window_set_transient_for(surface, parent);
        gobject.void.g_object_unref(parent);
      }
    }
  };
  app.setWindowParent(app.windowParent);
  return () => {
    if (exported) gdk.void.gdk_wayland_window_unexport_handle(gtk.ptr.gtk_widget_get_window(window));
    pending = [];
    callback = null;
    delete app.withWindowParent;
    delete app.setWindowParent;
  };
}
