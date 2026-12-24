// Start window-manager gestures from the original GDK button event, before
// WebKit's asynchronous page bridge can lose its timestamp or input grab.
export class GtkStyledWindow {
  constructor(app, window, web) {
    const gtk = Native.library('libgtk-3.so.0'), gdk = Native.library('libgdk-3.so.0');
    const objects = Native.library('libgobject-2.0.so.0');
    this.callback = Native.callback.i32(null, null, null, app.guarded((_web, event) => {
      const button = new Uint32Array(1);
      if (!gdk.gdk_event_get_button(event, button.buffer) || button[0] !== 1) return 0;
      const x = new Float64Array(1), y = new Float64Array(1);
      if (!gdk.gdk_event_get_coords(event, x.buffer, y.buffer)) return 0;
      const kind = app.styledWindow.hit(x[0], y[0],
        gtk.gtk_widget_get_allocated_width(web), gtk.gtk_widget_get_allocated_height(web));
      const edge = {nw: 0, n: 1, ne: 2, w: 3, e: 4, sw: 5, s: 6, se: 7}[kind?.slice(7)];
      if (kind !== 'drag' && edge === undefined) return 0;
      if (!gdk.gdk_event_get_root_coords(event, x.buffer, y.buffer)) return 0;
      app.evaluate?.('window.nicotineDismissMenus?.()');
      const time = gdk.u32.gdk_event_get_time(event);
      gtk.void.gtk_window_present_with_time(window, time);
      if (edge !== undefined) gtk.void.gtk_window_begin_resize_drag(window, edge, 1, Math.round(x[0]), Math.round(y[0]), time);
      else gtk.void.gtk_window_begin_move_drag(window, 1, Math.round(x[0]), Math.round(y[0]), time);
      return 1;
    }, 0));
    objects.u64.g_signal_connect_data(web, 'button-press-event', this.callback, null, undefined, 0);
  }
}

// A split-view window cannot use either view's edges as the window boundary.
// Put input-only resize regions on the parent and let the window manager own
// the actual gesture, exactly as for other GTK styled windows.
export function gtkOuterResize(app, window, content, connect) {
  const gtk = Native.library('libgtk-3.so.0'), gdk = Native.library('libgdk-3.so.0');
  const objects = Native.library('libgobject-2.0.so.0');
  const overlay = gtk.ptr.gtk_overlay_new();
  gtk.void.gtk_container_add(overlay, content);
  const display = gtk.ptr.gtk_widget_get_display(window);
  const cursors = [];
  // GTK alignment: fill=0, start=1, end=2. GDK edge ordering is 0..7.
  const edges = [
    ['nw-resize', 0, 1, 1, 12, 12], ['n-resize', 1, 0, 1, -1, 5],
    ['ne-resize', 2, 2, 1, 12, 12], ['w-resize', 3, 1, 0, 5, -1],
    ['e-resize', 4, 2, 0, 5, -1], ['sw-resize', 5, 1, 2, 12, 12],
    ['s-resize', 6, 0, 2, -1, 5], ['se-resize', 7, 2, 2, 12, 12],
  ];
  // Add sides first and corners last so the larger corner regions win.
  for (const [name, edge, halign, valign, width, height] of [...edges.slice(1, 2), ...edges.slice(3, 5), edges[6], edges[0], edges[2], edges[5], edges[7]]) {
    const grip = gtk.ptr.gtk_event_box_new();
    gtk.void.gtk_event_box_set_visible_window(grip, 0);
    gtk.void.gtk_event_box_set_above_child(grip, 1);
    gtk.void.gtk_widget_set_halign(grip, halign);
    gtk.void.gtk_widget_set_valign(grip, valign);
    gtk.void.gtk_widget_set_size_request(grip, width, height);
    const cursor = gdk.ptr.gdk_cursor_new_from_name(display, name);
    cursors.push(cursor);
    connect(grip, 'enter-notify-event', 'i32', [null, null, null], () => {
      const surface = gtk.ptr.gtk_widget_get_window(grip);
      if (!Native.isNull(surface)) gdk.void.gdk_window_set_cursor(surface, cursor);
      return 0;
    });
    connect(grip, 'leave-notify-event', 'i32', [null, null, null], () => {
      const surface = gtk.ptr.gtk_widget_get_window(grip);
      if (!Native.isNull(surface)) gdk.void.gdk_window_set_cursor(surface, null);
      return 0;
    });
    connect(grip, 'button-press-event', 'i32', [null, null, null], (_widget, event) => {
      const button = new Uint32Array(1), x = new Float64Array(1), y = new Float64Array(1);
      if (!gdk.gdk_event_get_button(event, button.buffer) || button[0] !== 1 ||
          !gdk.gdk_event_get_root_coords(event, x.buffer, y.buffer) || gtk.gtk_window_is_maximized(window)) return 0;
      gtk.void.gtk_window_begin_resize_drag(window, edge, 1, Math.round(x[0]), Math.round(y[0]), gdk.u32.gdk_event_get_time(event));
      return 1;
    });
    gtk.void.gtk_overlay_add_overlay(overlay, grip);
  }
  return {widget:overlay, close:() => { for (const cursor of cursors) if (!Native.isNull(cursor)) objects.void.g_object_unref(cursor); }};
}
