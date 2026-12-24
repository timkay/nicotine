// GIO uses the desktop's filesystem notifications. Registration and activation
// wake Dock immediately; the page does not poll the registry while idle.
export function watchDockDirectory(app, registry, connect, accepts, changed) {
  const gio = Native.library('libgio-2.0.so.0');
  const g = Native.library('libgobject-2.0.so.0');
  const glib = Native.library('libglib-2.0.so.0');
  const directory = gio.ptr.g_file_new_for_path(registry.root);
  const monitor = gio.ptr.g_file_monitor_directory(directory, 8, null, null); // WATCH_MOVES
  g.void.g_object_unref(directory);
  if (Native.isNull(monitor)) throw Error('Cannot watch Dock registrations');
  let pending = 0;
  const dispatch = Native.callback.i32(null, app.guarded(() => {
    pending = 0;
    changed();
    return 0;
  }, 0));
  connect(monitor, 'changed', 'void', [null, null, null, 0, null], (_monitor, file, other) => {
    for (const item of [file, other]) {
      if (Native.isNull(item)) continue;
      const path = gio.str.g_file_peek_path(item);
      if (path && accepts(path.slice(path.lastIndexOf('/') + 1)) && !pending)
        pending = glib.g_idle_add(dispatch, null);
    }
  });
  return () => {
    if (pending) glib.g_source_remove(pending);
    gio.g_file_monitor_cancel(monitor);
    g.void.g_object_unref(monitor);
  };
}
