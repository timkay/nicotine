// Query the compositor independently of GTK's selected display backend.
export function layerShellAvailable(app) {
  if (!app.environment('WAYLAND_DISPLAY')) return false;
  const glib = Native.library('libglib-2.0.so.0');
  const program = glib.ptr.g_find_program_in_path('quickshell');
  if (Native.isNull(program)) return false;
  glib.void.g_free(program);
  let api, display, registry, handle;
  const dl = Native.library('libdl.so.2');
  try {
    handle = dl.ptr.dlopen('libwayland-client.so.0', 1);
    if (Native.isNull(handle)) return false;
    api = Native.library('libwayland-client.so.0');
    display = api.ptr.wl_display_connect(null);
    if (Native.isNull(display)) return false;
    const type = dl.ptr.dlsym(handle, 'wl_registry_interface');
    registry = api.ptr.wl_proxy_marshal_flags.variadic(5)(display, 1, type, 1, 0, null);
    if (Native.isNull(registry)) return false;
    const globals = new Set();
    const global = Native.callback.void(null, null, 0, null, 0, (_data, _registry, id, name) => {
      const text = app.libc.str.strncpy(new ArrayBuffer(128), name, 127n);
      if (text === 'zwlr_layer_shell_v1') globals.add(id);
    });
    const removed = Native.callback.void(null, null, 0, (_data, _registry, id) => globals.delete(id));
    const listener = new BigUint64Array([Native.address(global), Native.address(removed)]);
    if (api.wl_proxy_add_listener(registry, listener.buffer, null)) return false;
    return api.wl_display_roundtrip(display) >= 0 && globals.size > 0;
  } catch (_) {
    return false;
  } finally {
    if (registry && !Native.isNull(registry)) api.void.wl_proxy_destroy(registry);
    if (display && !Native.isNull(display)) api.void.wl_display_disconnect(display);
    if (handle && !Native.isNull(handle)) dl.dlclose(handle);
  }
}
