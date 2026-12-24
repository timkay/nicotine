import { isIP } from '../ip.js';

// GIO runs the system reverse lookup on its workers. Some Linux NSS setups
// omit private-LAN mDNS records that the local Avahi daemon already knows.
export class ReverseResolver {
  constructor() {
    this.gio = Native.library('libgio-2.0.so.0');
    this.glib = Native.library('libglib-2.0.so.0');
    this.objects = Native.library('libgobject-2.0.so.0');
    this.context = this.glib.ptr.g_main_context_new();
    this.pending = new Map();
    this.nextId = 1n;
    // One callback for this resolver's lifetime, dispatched only by our poll.
    this.reply = Native.callback.void(null, null, null, (source, result, data) => {
      const request = this.pending.get(Native.address(data));
      if (request) request.complete(source, result);
    });
  }

  start(address) {
    if (!isIP(address)) throw Error('Invalid reverse lookup address');
    const {gio, glib, objects, context, reply} = this;
    const id = this.nextId++, data = Native.pointer(id);
    const cancel = gio.ptr.g_cancellable_new();
    let name = null, cancelled = false, failure;
    const request = {finish:systemName, complete:(source, result) => {
      try { if (cancelled) name = ''; else request.finish(source, result); }
      catch (error) { failure = error; name = ''; }
      if (name !== null) {
        this.pending.delete(id);
        objects.void.g_object_unref(cancel);
      }
    }};
    function systemName(resolver, result) {
      const string = gio.ptr.g_resolver_lookup_by_address_finish(resolver, result, null);
      if (!Native.isNull(string)) {
        try { name = glib.str.g_strchomp(string); }
        finally { glib.void.g_free(string); }
        if (name && !isIP(name)) return;
        name = null;
      }
      request.finish = connectAvahi;
      gio.void.g_bus_get(1, cancel, reply, data); // System bus.
    }
    function connectAvahi(_source, result) {
      const bus = gio.ptr.g_bus_get_finish(result, null);
      if (Native.isNull(bus)) { name = ''; return; }
      try {
        const args = glib.ptr.g_variant_new.variadic(1)('(iisu)', -1, -1, address, 0);
        request.finish = avahiName;
        gio.void.g_dbus_connection_call(bus, 'org.freedesktop.Avahi', '/', 'org.freedesktop.Avahi.Server',
          'ResolveAddress', args, null, 0, 3000, cancel, reply, data);
      } finally { objects.void.g_object_unref(bus); }
    }
    function avahiName(bus, result) {
      const tuple = gio.ptr.g_dbus_connection_call_finish(bus, result, null);
      if (Native.isNull(tuple)) { name = ''; return; }
      try {
        name = '';
        if (glib.str.g_variant_get_type_string(tuple) !== '(iiissu)') return;
        const field = glib.ptr.g_variant_get_child_value(tuple, 4n);
        try { name = glib.str.g_variant_get_string(field, null); }
        finally { glib.void.g_variant_unref(field); }
      } finally { glib.void.g_variant_unref(tuple); }
    }

    const resolver = gio.ptr.g_resolver_get_default();
    const inet = gio.ptr.g_inet_address_new_from_string(address);
    glib.void.g_main_context_push_thread_default(context);
    try {
      this.pending.set(id, request);
      gio.void.g_resolver_lookup_by_address_async(resolver, inet, cancel, reply, data);
    } catch (error) {
      this.pending.delete(id); objects.void.g_object_unref(cancel); throw error;
    } finally {
      glib.void.g_main_context_pop_thread_default(context);
      objects.void.g_object_unref(inet); objects.void.g_object_unref(resolver);
    }
    return {
      get finished() { return name !== null; },
      cancel() {
        if (name !== null) return true;
        if (!cancelled) { cancelled = true; gio.void.g_cancellable_cancel(cancel); }
        return false;
      },
      poll() {
        if (name === null) {
          glib.void.g_main_context_push_thread_default(context);
          try { glib.g_main_context_iteration(context, 0); }
          finally { glib.void.g_main_context_pop_thread_default(context); }
        }
        if (failure) throw failure;
        return name;
      },
    };
  }

  close() { this.glib.void.g_main_context_unref(this.context); }
}
