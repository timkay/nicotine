import {DockGuest} from './guest.js';
import {watchDockDirectory} from './watch-gtk.js';
import {DockRegistry} from './registry.js';

// GtkPlug/GtkSocket embed existing widgets across processes on X11/XWayland.
// Native Wayland deliberately does not advertise this capability.
export function installGtkDock(app, window, content, connect, {standaloneParent = window, chrome = null, save = () => app.save?.()} = {}) {
  if (!app.dockable || !app.windowCapabilities.restorePosition || app.sessionMode) return null;
  const gtk = Native.library('libgtk-3.so.0'), g = Native.library('libgobject-2.0.so.0');
  let plug = null;
  chrome ??= hidden => app.evaluate(`window.nicotineToolbar?.setDocked(${hidden});
    document.documentElement.classList.toggle('nicotine-docked',${hidden});`);
  const move = (from, to) => {
    g.void.g_object_ref(content);
    gtk.void.gtk_container_remove(from, content);
    gtk.void.gtk_container_add(to, content);
    g.void.g_object_unref(content);
  };
  const guest = new DockGuest(app, {
    show() { gtk.void.gtk_widget_show_all(window); },
    attach(socket) {
      if (!/^[0-9]+$/.test(socket || '')) throw Error('Invalid Dock socket');
      plug = gtk.ptr.gtk_plug_new(BigInt(socket));
      connect(plug, 'delete-event', 'i32', [null,null,null], () => { guest.detach(); return 1; });
      if (gtk.gtk_widget_get_mapped(window)) save();
      move(standaloneParent, plug);
      gtk.void.gtk_widget_hide(window);
      chrome(true);
      gtk.void.gtk_widget_show_all(plug);
    },
    detach(hidden) {
      if (!plug) return;
      move(plug, standaloneParent);
      const previous = plug; plug = null;
      gtk.void.gtk_widget_destroy(previous);
      chrome(false);
      if (!hidden) gtk.void.gtk_widget_show_all(window);
    }
  });
  guest.closeWatch = watchDockDirectory(app, guest.registry, connect,
    name => name === guest.id + '-command.json' || name === 'host.json', () => guest.poll());
  return guest;
}

export function installGtkDockHost(app, content, connect) {
  if (!app.windowCapabilities.restorePosition) throw Error('Dock requires X11/XWayland on Linux. Native Wayland does not support cross-process window embedding.');
  const gtk = Native.library('libgtk-3.so.0');
  const overlay = gtk.ptr.gtk_overlay_new();
  gtk.void.gtk_container_add(overlay, content);
  const sockets = new Map();
  const allocation = new Int32Array([0, 0, 1, 1]);
  // GtkSocket's size request is only a minimum. Assign the selected tab its
  // actual content rectangle so an old guest requisition cannot prevent shrink.
  connect(overlay, 'get-child-position', 'i32', [null, null, null, null], (_overlay, _child, result) => {
    app.libc.ptr.memcpy(result, allocation.buffer, 16n);
    return 1;
  });
  app.dockNative = {
    create(id) {
      if (sockets.has(id)) return String(gtk.u64.gtk_socket_get_id(sockets.get(id)));
      const socket = gtk.ptr.gtk_socket_new();
      gtk.void.gtk_overlay_add_overlay(overlay, socket);
      connect(socket, 'plug-removed', 'i32', [null,null], () => 1);
      gtk.void.gtk_widget_realize(socket);
      sockets.set(id, socket);
      return String(gtk.u64.gtk_socket_get_id(socket));
    },
    layout(selected, rect) {
      const changed = allocation[0] !== rect.x || allocation[1] !== rect.y ||
        allocation[2] !== rect.width || allocation[3] !== rect.height;
      if (changed) allocation.set([rect.x, rect.y, rect.width, rect.height]);
      for (const [id, socket] of sockets) {
        if (id !== selected) { gtk.void.gtk_widget_hide(socket); continue; }
        if (changed) gtk.void.gtk_widget_queue_resize(socket);
        gtk.void.gtk_widget_show(socket);
      }
    },
    remove(id) {
      const socket = sockets.get(id);
      if (socket) { gtk.void.gtk_widget_destroy(socket); sockets.delete(id); }
    }
  };
  const registry = new DockRegistry();
  app.closeDockWatch = watchDockDirectory(app, registry, connect,
    name => name.endsWith('.json') && !name.endsWith('-command.json') && name !== 'host.json',
    () => { if (app.ready) app.scan(); });
  return overlay;
}
