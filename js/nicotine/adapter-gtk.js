import { keepMenuOpen } from './menu-keep-open-gtk.js';
import { installGtkWindowParent } from './window-parent-gtk.js';
import { installUpdateMenu } from './updates/menu-gtk.js';
import { presentGtkWindow } from './gtk-activation.js';
import { showThemeDialog } from './theme/dialog-gtk.js';
import { setWindowIcon } from './icon-linux.js';
import { showError } from './error-linux.js';
import { normalizeKey } from './keys.js';
import { outputPointer, memoryReader, utf8, wide, wideText } from './text.js';
import { Adapter } from './adapter.js';
import { createDrawing } from './drawing-cairo.js';
import { configureStartup, loginStartup } from './startup-linux.js';
import { HyprlandPosition } from './hyprland-position.js';

export class GtkAdapter extends Adapter {
  showError(error) { showError(error); }

  createDrawing(app) { return createDrawing(app); }

  // Shared frame capture and remapping for GTK WebView windows. App state owns
  // the desired frame; individual apps only choose their layout and size.
  manageWindowFrame(app, window, connect) {
    const gtk = Native.library('libgtk-3.so.0'), gdk = Native.library('libgdk-3.so.0');
    const hyprland = !app.windowCapabilities.restorePosition && !!app.environment('HYPRLAND_INSTANCE_SIGNATURE');
    connect(window, 'map-event', 'i32', [null, null, null], () => {
      if (app.windowCapabilities.restorePosition && Number.isFinite(app.state.x) && Number.isFinite(app.state.y))
        gtk.void.gtk_window_move(window, app.state.x, app.state.y);
      return 0;
    });
    const save = () => {
      if (!gtk.gtk_widget_get_mapped(window) || (!hyprland && gtk.gtk_window_is_maximized(window))) return;
      const surface = gtk.ptr.gtk_widget_get_window(window);
      if (Native.isNull(surface) || (gdk.gdk_window_get_state(surface) & 16)) return;
      const x = new Int32Array(1), y = new Int32Array(1), width = new Int32Array(1), height = new Int32Array(1);
      gtk.void.gtk_window_get_position(window, x.buffer, y.buffer);
      gtk.void.gtk_window_get_size(window, width.buffer, height.buffer);
      Object.assign(app.state, {width: width[0], height: height[0]});
      if (app.windowCapabilities.restorePosition) Object.assign(app.state, {x: x[0], y: y[0]});
      app.save();
    };
    app.hide ??= () => { save(); gtk.void.gtk_widget_hide(window); };
    app.minimize ??= () => { save(); gtk.void.gtk_window_iconify(window); };
    app.isMinimized ??= () => {
      const surface = gtk.ptr.gtk_widget_get_window(window);
      return !Native.isNull(surface) && Boolean(gdk.gdk_window_get_state(surface) & 2);
    };
    app.closeForReload = () => { save(); app.quit(); };
    return save;
  }

  runBasic(app) {
    const cairo = app.drawing.cairo;
    const gtk = Native.library('libgtk-3.so.0'),
      g = Native.library('libgobject-2.0.so.0'),
      glib = Native.library('libglib-2.0.so.0');
    const gdk = Native.library('libgdk-3.so.0');
    if (!gtk.gtk_init_check(null, null))
      throw new Error('No GTK display. Use a desktop session or --render file.png.');
    const window = gtk.ptr.gtk_window_new(0),
      area = gtk.ptr.gtk_drawing_area_new(),
      overlay = gtk.ptr.gtk_overlay_new(),
      entry = gtk.ptr.gtk_entry_new();
    app.window = window;
    app.raise = () => presentGtkWindow(window);
    app.showThemeDialog = (settings, select, edit) => showThemeDialog(window, settings, select, edit);
    setWindowIcon(window, app);
    gtk.gtk_window_set_title(window, app.windowTitle ?? app.title);
    gtk.gtk_window_set_default_size(window, 360, 360);
    gtk.gtk_window_set_decorated(window, 0);
    if (app.popup) {
      gtk.void.gtk_window_set_type_hint(window, 1); // DIALOG: floating placement on tiling desktops.
      gtk.void.gtk_window_set_resizable(window, 0);
      gtk.void.gtk_window_set_position(window, 1); // Center before the first map, never while dragging.
    }
    // GdkGeometry: eight ints, two doubles, then a gravity enum.
    const geometry = Native.buffer(56),
      geometryView = new DataView(geometry);
    geometryView.setInt32(0, 180, true);
    geometryView.setInt32(4, 180, true);
    geometryView.setFloat64(32, app.aspectRatio ?? 1, true);
    geometryView.setFloat64(40, app.aspectRatio ?? 1, true);
    if (!app.popup) gtk.void.gtk_window_set_geometry_hints(window, null, geometry, 2 | 16);
    gtk.gtk_widget_set_app_paintable(window, 1);
    const screen = gtk.ptr.gtk_widget_get_screen(window);
    const visual = gdk.ptr.gdk_screen_get_rgba_visual(screen);
    if (!Native.isNull(visual)) gtk.gtk_widget_set_visual(window, visual);
    gtk.gtk_container_add(window, overlay);
    gtk.gtk_container_add(overlay, area);
    gtk.gtk_overlay_add_overlay(overlay, entry);
    gtk.gtk_widget_set_halign(entry, 1); // GTK_ALIGN_START
    gtk.gtk_widget_set_valign(entry, 1); // GTK_ALIGN_START
    gtk.gtk_widget_set_can_focus(entry, 1);
    gtk.gtk_widget_set_focus_on_click(entry, 1);
    gtk.gtk_widget_set_no_show_all(entry, 1);
    gtk.gtk_entry_set_placeholder_text(entry, app.editor.placeholder);
    gtk.gtk_entry_set_max_length(entry, app.editor.maxLength);
    gtk.gtk_widget_hide(entry);
    gtk.gtk_widget_add_events(area, 256 | 512 | 4);
    const connect = g.u64.g_signal_connect_data;
    const widgetWidth = gtk.gtk_widget_get_allocated_width,
      widgetHeight = gtk.gtk_widget_get_allocated_height;
    function positionEntry() {
      const surfaceWidth = widgetWidth(area), surfaceHeight = widgetHeight(area);
      const size = Math.min(surfaceWidth, surfaceHeight), scale = size / 250.0;
      gtk.gtk_widget_set_margin_start(entry, Math.round((surfaceWidth - size) / 2 + 42.0 * scale));
      gtk.gtk_widget_set_margin_top(entry, Math.round((surfaceHeight - size) / 2 + 119.0 * scale));
      gtk.gtk_widget_set_size_request(entry, Math.round(166.0 * scale), Math.round(28.0 * scale));
    }
    const entryKeyval = Native.buffer(4),
      entryKeyView = new DataView(entryKeyval);
    connect(entry, 'changed', Native.callback.void(null, null, () => {
      app.state.edit = gtk.str.gtk_entry_get_text(entry) || '';
      app.requestDraw();
    }), null, null, 0);
    connect(entry, 'activate', Native.callback.void(null, null, app.acceptText), null, null, 0);
    connect(entry, 'key-press-event', Native.callback.i32(null, null, null, (_, event) => {
      if (gdk.gdk_event_get_keyval(event, entryKeyval) && normalizeKey(entryKeyView.getUint32(0, true)) === app.KEY.escape) {
        app.cancelText();
        return 1;
      }
      return 0;
    }), null, null, 0);
    app.nativeTextInput = true;
    app.openTextEditor = () => {
      positionEntry();
      gtk.gtk_entry_set_text(entry, app.state.edit);
      gtk.gtk_widget_show(entry);
      gtk.gtk_widget_grab_focus(entry);
      gtk.gtk_window_set_focus(window, entry);
      app.requestDraw();
    };
    app.closeTextEditor = () => {
      gtk.gtk_widget_hide(entry);
      gtk.gtk_widget_grab_focus(area);
      gtk.gtk_window_set_focus(window, area);
    };
    // Per-user state stays outside the executable/source package.
    const activeDisplay = gtk.ptr.gtk_widget_get_display(window);
    const displayType = g.str.g_type_name_from_instance(activeDisplay);
    const canKeepAbove = app.setWindowBackend(displayType).alwaysOnTop;
    const settingsDir = glib.str.g_get_user_config_dir() + '/nicotine';
    configureStartup(app, app.id, app.title);
    const settingsPath = settingsDir + `/${app.id}-gtk.ini`;
    const settings = glib.ptr.g_key_file_new();
    const getSetting = (name) => glib.g_key_file_get_integer(settings, 'window', name, null);
    let saved = null,
      restoreUntil = 0,
      saveTimer = 0,
      warned = false;
    app.setTopmost = (value) => {
      if (value && !canKeepAbove) {
        app.state.overlay = 'topmost';
        app.state.notice = app.windowCapabilities.limitation;
        return false;
      }
      gtk.void.gtk_window_set_keep_above(window, Number(value));
      glib.void.g_key_file_set_integer(settings, 'window', 'always_on_top', Number(value));
      saveGeometry();
    };
    if (glib.g_key_file_load_from_file(settings, settingsPath, 0, null)) {
      app.state.topmost = canKeepAbove && getSetting('always_on_top') === 1;
      gtk.void.gtk_window_set_keep_above(window, Number(app.state.topmost));
      const surfaceWidth = getSetting('width'),
        surfaceHeight = getSetting('height');
      if (surfaceWidth >= 180 && surfaceHeight >= 180 && surfaceWidth <= 8192 && surfaceHeight <= 8192) {
        let x = getSetting('x'),
          y = getSetting('y'),
          rw = surfaceWidth,
          rh = surfaceHeight;
        const monitor = gdk.ptr.gdk_display_get_monitor_at_point(activeDisplay, x, y);
        if (!Native.isNull(monitor)) {
          const rect = Native.buffer(16);
          gdk.void.gdk_monitor_get_workarea(monitor, rect);
          const available = Array.from(new Int32Array(rect));
          if (available[2] > 0 && available[3] > 0) {
            [x, y, rw, rh] = app.fitGeometry([x, y, rw, rh], available);
          }
        }
        gtk.gtk_window_set_default_size(window, rw, rh);
        if (app.windowCapabilities.restorePosition) gtk.gtk_window_move(window, x, y);
      }
    }
    if (app.windowCapabilities.restorePosition) {
      const size = new Int32Array(2), position = new Int32Array(2), workArea = new Int32Array(4);
      gtk.void.gtk_window_get_default_size(window, size.buffer, Native.pointer(Native.address(size.buffer) + 4n));
      gtk.void.gtk_window_get_position(window, position.buffer, Native.pointer(Native.address(position.buffer) + 4n));
      const monitor = gdk.ptr.gdk_display_get_monitor_at_point(activeDisplay, position[0], position[1]);
      gdk.void.gdk_monitor_get_workarea(monitor, workArea.buffer);
      const [x, y, width, height] = app.placeWindow([position[0], position[1], size[0], size[1]], Array.from(workArea));
      if (app.popup) gtk.void.gtk_widget_set_size_request(area, width, height);
      gtk.void.gtk_window_set_default_size(window, width, height);
      gtk.void.gtk_window_move(window, x, y);
    }
    function saveGeometry() {
      if (!saved && !app.state.topmost) return;
      if (
        glib.g_mkdir_with_parents(settingsDir, 448) !== 0 ||
        !glib.g_key_file_save_to_file(settings, settingsPath, null)
      ) {
        if (!warned) {
          console.error(`Cannot save ${app.id} geometry:`, settingsPath);
          warned = true;
        }
      }
    }
    const persist = Native.callback.i32(null, () => {
      saveTimer = 0;
      saveGeometry();
      return 0;
    });
    const posX = Native.buffer(4),
      posY = Native.buffer(4),
      sizeW = Native.buffer(4),
      sizeH = Native.buffer(4);
    app.observeGeometry = () => {
      gtk.void.gtk_window_get_position(window, posX, posY);
      gtk.void.gtk_window_get_size(window, sizeW, sizeH);
      const values = [posX, posY, sizeW, sizeH].map((b) => new DataView(b).getInt32(0, true));
      if (values[2] < 180 || values[3] < 180) return 0;
      // GTK emits a configure event for the temporary default geometry before
      // the restored position is applied after the window is shown. Do not
      // overwrite the saved frame with that transient value.
      // Accept the actual placement after startup, even if the window manager
      // adjusted the requested geometry for screen bounds or minimum size.
      if (Date.now() < restoreUntil) return 0;
      if (saved && values.every((v, i) => v === saved[i])) return 0;
      saved = values;
      if (app.windowCapabilities.restorePosition) app.recordWindowGeometry(values);
      ['x', 'y', 'width', 'height'].forEach((key, i) =>
        (i >= 2 || app.windowCapabilities.restorePosition) &&
          glib.void.g_key_file_set_integer(settings, 'window', key, values[i]),
      );
      if (saveTimer) glib.g_source_remove(saveTimer);
      saveTimer = glib.g_timeout_add(250, persist, null);
      return 0;
    };
    connect(
      window,
      'configure-event',
      Native.callback.i32(null, null, null, app.observeGeometry),
      null,
      null,
      0,
    );
    const mainQuit = gtk.void.gtk_main_quit;
    app.quit = () => {
      saveGeometry();
      mainQuit();
    };
    app.requestDraw = () => gtk.gtk_widget_queue_draw(area);
    connect(window, 'destroy', Native.callback.void(null, null, app.quit), null, null, 0);
    const regionCreate = cairo.ptr.cairo_region_create;
    const regionUnion = cairo.cairo_region_union_rectangle;
    const regionFree = cairo.void.cairo_region_destroy;
    let shapedWidth = 0,
      shapedHeight = 0;
    function shape(surfaceWidth, surfaceHeight) {
      if (surfaceWidth === shapedWidth && surfaceHeight === shapedHeight) return;
      if (app.fullWindowInput) {
        // Restore the full rectangle instead of clipping a non-circular app.
        gtk.gtk_widget_shape_combine_region(window, null);
        gtk.gtk_widget_input_shape_combine_region(window, null);
        shapedWidth = surfaceWidth;
        shapedHeight = surfaceHeight;
        return;
      }
      const region = regionCreate(),
        rectangle = Native.buffer(16),
        v = new DataView(rectangle);
      const radius = (Math.min(surfaceWidth, surfaceHeight) * 123.5) / 250;
      for (let y = 0; y < surfaceHeight; y++) {
        const dy = y + 0.5 - surfaceHeight / 2;
        if (Math.abs(dy) >= radius) continue;
        const dx = Math.sqrt(radius * radius - dy * dy),
          left = Math.floor(surfaceWidth / 2 - dx),
          right = Math.ceil(surfaceWidth / 2 + dx);
        v.setInt32(0, left, true);
        v.setInt32(4, y, true);
        v.setInt32(8, right - left, true);
        v.setInt32(12, 1, true);
        regionUnion(region, rectangle);
      }
      gtk.gtk_widget_shape_combine_region(window, region);
      // X11 already clips input to the bounding shape. GTK scales that shape
      // for HiDPI, but its separate X11 input mask uses unscaled coordinates.
      if (displayType !== 'GdkX11Display') gtk.gtk_widget_input_shape_combine_region(window, region);
      regionFree(region);
      shapedWidth = surfaceWidth;
      shapedHeight = surfaceHeight;
    }
    connect(
      area,
      'draw',
      Native.callback.i32(null, null, null, app.guarded((_, context) => {
        const surfaceWidth = widgetWidth(area),
          surfaceHeight = widgetHeight(area);
        shape(surfaceWidth, surfaceHeight);
        positionEntry();
        app.draw(context, surfaceWidth, surfaceHeight);
        app.drawing.windowBorder(context, surfaceWidth, surfaceHeight);
        return 0;
      }, 0)),
      null,
      null,
      0,
    );
    const keyval = Native.buffer(4),
      kv = new DataView(keyval);
    const button = Native.buffer(4),
      buttonView = new DataView(button);
    const eventTime = gdk.u32.gdk_event_get_time;
    const beginMove = gtk.void.gtk_window_begin_move_drag;
    const beginResize = gtk.void.gtk_window_begin_resize_drag;
    function rimEdge(point) {
      const sector = app.rimSector(point.x, point.y, widgetWidth(area), widgetHeight(area));
      return sector < 0 ? -1 : [4, 7, 6, 5, 3, 0, 1, 2][sector];
    }
    const cursorNames = [
      'nw-resize',
      'n-resize',
      'ne-resize',
      'w-resize',
      'e-resize',
      'sw-resize',
      's-resize',
      'se-resize',
    ];
    const cursors = cursorNames.map((name) => gdk.ptr.gdk_cursor_new_from_name(activeDisplay, name));
    let cursorEdge = -2;
    function showCursor(edge) {
      if (edge === cursorEdge) return;
      const surface = gtk.ptr.gtk_widget_get_window(area);
      if (!Native.isNull(surface)) gdk.gdk_window_set_cursor(surface, edge < 0 ? null : cursors[edge]);
      cursorEdge = edge;
    }
    function eventPoint(event, root = false) {
      const xb = Native.buffer(8),
        yb = Native.buffer(8);
      const get = root ? gdk.gdk_event_get_root_coords : gdk.gdk_event_get_coords;
      if (!get(event, xb, yb)) return null;
      return {
        x: new DataView(xb).getFloat64(0, true),
        y: new DataView(yb).getFloat64(0, true),
      };
    }
    let pressed = null;
    connect(
      area,
      'button-press-event',
      Native.callback.i32(null, null, null, (_, event) => {
        if (!gdk.gdk_event_get_button(event, button) || buttonView.getUint32(0, true) !== 1) return 0;
        const point = eventPoint(event),
          root = eventPoint(event, true);
        if (point && root) {
          const edge = rimEdge(point);
          if (edge >= 0) {
            pressed = null;
            beginResize(
              window,
              edge,
              1,
              Math.round(root.x),
              Math.round(root.y),
              Native.u32(eventTime(event)),
            );
            return 1;
          }
          // Use a dedicated lower-face drag band. Starting the compositor
          // move from the original button press is more reliable than waiting
          // for a later motion event, especially on Wayland/XWayland.
          const surfaceHeight = widgetHeight(area);
          if (app.dragBand && !app.state.menu && !app.state.overlay && point.y > surfaceHeight * 0.82 &&
              point.y < surfaceHeight * 0.90) {
            pressed = null;
            beginMove(
              window,
              1,
              Math.round(root.x),
              Math.round(root.y),
              Native.u32(eventTime(event)),
            );
            return 1;
          }
        }
        pressed =
          point && root
            ? {
                point,
                root,
                time: eventTime(event),
              }
            : null;
        return 1;
      }),
      null,
      null,
      0,
    );
    connect(
      area,
      'motion-notify-event',
      Native.callback.i32(null, null, null, (_, event) => {
        const point = eventPoint(event);
        if (point) showCursor(rimEdge(point));
        if (!pressed) return 0;
        const root = eventPoint(event, true);
        if (root && Math.hypot(root.x - pressed.root.x, root.y - pressed.root.y) >= 5) {
          const start = pressed;
          pressed = null;
          beginMove(window, 1, Math.round(start.root.x), Math.round(start.root.y), Native.u32(start.time));
        }
        return 1;
      }),
      null,
      null,
      0,
    );
    connect(
      area,
      'button-release-event',
      Native.callback.i32(null, null, null, (_, event) => {
        if (!gdk.gdk_event_get_button(event, button) || buttonView.getUint32(0, true) !== 1) return 0;
        const start = pressed;
        pressed = null;
        const root = eventPoint(event, true);
        if (start && root && Math.hypot(root.x - start.root.x, root.y - start.root.y) < 5)
          app.click(start.point.x, start.point.y);
        return 1;
      }),
      null,
      null,
      0,
    );
    connect(
      window,
      'key-press-event',
      Native.callback.i32(null, null, null, (_, event) => {
        // Once GtkEntry owns focus, let its standard key handling process
        // characters, selection, Backspace, and Return.
        if (app.nativeTextInput && app.isTextEditing()) return 0;
        if (gdk.gdk_event_get_keyval(event, keyval)) app.key(kv.getUint32(0, true));
        return 1;
      }),
      null,
      null,
      0,
    );
    let timer = 0;
    const tick = Native.callback.i32(null, () => {
      timer = 0;
      app.pollReload();
      if (!app.reloadMonitor?.requested && (app.tick() || app.reloadMonitor)) app.rescheduleTick();
      return 0; // GLib waits for this one deadline, rather than repeating.
    });
    app.rescheduleTick = () => {
      if (timer) glib.g_source_remove(timer);
      timer = 0;
      const delay = app.reloadDelay(app.tickDelay());
      if (Number.isFinite(delay)) {
        timer = glib.g_timeout_add(Math.max(1, Math.ceil(delay)), tick, null);
      }
    };
    app.rescheduleTick();
    restoreUntil = Date.now() + 500;
    const closeWindowParent = installGtkWindowParent(app, window);
    if (app.alwaysOnTop) { app.setTopmost(true); app.state.topmost = true; }
    if (app.dismissOnBlur) {
      let focused = false;
      connect(window, 'focus-in-event', Native.callback.i32(null, null, null, () => { focused = true; return 0; }), null, undefined, 0);
      connect(window, 'focus-out-event', Native.callback.i32(null, null, null, () => { if (focused) app.quit(); return 0; }), null, undefined, 0);
    }
    gtk.gtk_widget_show_all(window);
    const position = new HyprlandPosition(app);
    try { gtk.gtk_main(); }
    finally { closeWindowParent(); position.close(); app.window = null; }
    if (timer) glib.g_source_remove(timer);
    if (saveTimer) glib.g_source_remove(saveTimer);
    saveGeometry();
    glib.void.g_key_file_free(settings);
    for (const cursor of cursors) if (!Native.isNull(cursor)) g.g_object_unref(cursor);
  }
  createListWindow(app) {
    const theme = app.listAppearance;
    app.check(native.gtk_init_check(null, null), 'Cannot initialize GTK. A desktop session is required.');
    app.setWindowBackend(native.str.g_type_name_from_instance(native.ptr.gdk_display_get_default()));
    const window = native.ptr.gtk_window_new(0);
    app.window = window;
    app.raise = () => presentGtkWindow(window);
    app.showThemeDialog = (settings, select, edit) => showThemeDialog(window, settings, select, edit);
    setWindowIcon(window, app);
    native.void.gtk_window_set_default_size(window, 280, 180);
    const box = native.ptr.gtk_box_new(1, 6);
    native.void.gtk_container_set_border_width(box, 6);
    native.void.gtk_container_add(window, box);
    const header = native.ptr.gtk_header_bar_new();
    native.void.gtk_header_bar_set_show_close_button(header, false);
    native.void.gtk_widget_set_size_request(header, -1, 28); // two-thirds of the default titlebar height
    native.void.gtk_window_set_titlebar(window, header);
    native.void.gtk_window_set_title(window, app.title);
    const title = native.ptr.gtk_label_new(app.title);
    native.void.gtk_label_set_ellipsize(title, 3);
    native.void.gtk_label_set_width_chars(title, 12);
    native.void.gtk_header_bar_set_custom_title(header, title);
    const hamburger = native.ptr.gtk_menu_button_new();
    native.void.gtk_widget_set_focus_on_click(hamburger, 0);
    native.void.gtk_button_set_relief(hamburger, 2); // GTK_RELIEF_NONE
    const menuIcon = native.ptr.gtk_image_new_from_icon_name('open-menu-symbolic', 1);
    const menuOverlay = native.ptr.gtk_overlay_new();
    const updateDot = native.ptr.gtk_label_new('');
    native.void.gtk_label_set_markup(updateDot, '<span foreground="#d88a00" size="small">●</span>');
    native.void.gtk_widget_set_halign(updateDot, 2);
    native.void.gtk_widget_set_valign(updateDot, 1);
    native.void.gtk_widget_set_no_show_all(updateDot, true);
    native.void.gtk_container_add(menuOverlay, menuIcon);
    native.void.gtk_overlay_add_overlay(menuOverlay, updateDot);
    native.void.gtk_widget_show(menuIcon);
    native.void.gtk_widget_show(menuOverlay);
    native.void.gtk_button_set_image(hamburger, menuOverlay);
    native.void.gtk_button_set_always_show_image(hamburger, true);
    native.void.gtk_widget_set_tooltip_text(hamburger, 'Menu');
    app.setUpdateAttention = item => {
      if (item?.attention) native.void.gtk_widget_show(updateDot);
      else native.void.gtk_widget_hide(updateDot);
      native.void.gtk_widget_set_tooltip_text(hamburger, item?.attention ? item.label : 'Menu');
    };
    native.void.gtk_header_bar_pack_start(header, hamburger);
    const popup = native.ptr.gtk_menu_new();
    const items = {};
    let updatingMenu = false;
    function signal(widget, name, handler) {
      native.u64.g_signal_connect_data(widget, name,
        Native.callback.void(null, null, handler), null, null, 0);
    }
    const startup = loginStartup(app, app.id, app.title);
    app.state.startup = startup.enabled();
    if (app.state.startup) startup.set(true);
    keepMenuOpen(native, popup, selected => {
      const action = app.nativeMenuItems.find(item => item.checked !== undefined &&
        Native.address(items[item.id]) === Native.address(selected))?.id;
      if (!action) return false;
      app.menu(action);
      return true;
    });
    for (const {id: action, label, checked} of app.nativeMenuItems) {
      const item = checked !== undefined ? native.ptr.gtk_check_menu_item_new_with_label(label)
        : native.ptr.gtk_menu_item_new_with_label(label);
      native.void.gtk_menu_shell_append(popup, item);
      signal(item, 'activate', () => {
        if (updatingMenu) return;
        if (checked === undefined) native.void.gtk_menu_popdown(popup);
        app.menu(action);
      });
      items[action] = item;
    }
    installUpdateMenu(app, native, popup, 4);
    native.void.gtk_widget_show_all(popup);
    native.void.gtk_menu_button_set_popup(hamburger, popup);
    const scroll = native.ptr.gtk_scrolled_window_new(null, null);
    native.void.gtk_scrolled_window_set_policy(scroll, 2, 1); // horizontal never, vertical automatic
    native.void.gtk_box_pack_start(box, scroll, true, true, 0);
    const list = native.ptr.gtk_box_new(1, 4);
    native.void.gtk_container_add(scroll, list);
    const emptyLabel = native.ptr.gtk_label_new(app.emptyMessage());
    native.void.gtk_label_set_ellipsize(emptyLabel, 3);
    native.void.gtk_style_context_add_class(native.ptr.gtk_widget_get_style_context(emptyLabel), 'network-empty');
    native.void.gtk_box_pack_start(box, emptyLabel, true, true, 0);
    native.void.gtk_widget_set_no_show_all(emptyLabel, true);
    native.void.gtk_widget_set_no_show_all(scroll, true);

    let closed = false;
    let lastRows = '';
    let lastStatus = '';
    let lastEmpty = '';
    let lastStale = null;
    let buttons = [];
    let restoredPosition = null;
    let restoreUntil = 0;
    const settings = native.ptr.g_key_file_new();
    const settingsDirectory = native.str.g_get_user_config_dir() + '/nicotine';
    const settingsPath = settingsDirectory + `/${app.id}.ini`;
    let savedGeometry = '';
    function saveSettings() {
      if (app.selfTest || !native.gtk_widget_get_mapped(window)) return;
      const x = new ArrayBuffer(4), y = new ArrayBuffer(4);
      const width = new ArrayBuffer(4), height = new ArrayBuffer(4);
      native.void.gtk_window_get_position(window, x, y);
      native.void.gtk_window_get_size(window, width, height);
      const values = [x, y, width, height].map(value => new Int32Array(value)[0]);
      // Allow initial window-manager placement to settle, then accept its
      // actual geometry even when minimum size or screen bounds changed.
      if (Date.now() < restoreUntil) return;
      if (app.windowCapabilities.restorePosition) app.recordWindowGeometry(values);
      values.push(Number(app.state.top));
      const signature = values.join(',');
      if (signature === savedGeometry) return;
      ['x', 'y', 'width', 'height', 'top'].forEach((key, index) =>
        (app.windowCapabilities.restorePosition || (index >= 2 && index <= 3)) &&
          native.void.g_key_file_set_integer(settings, 'window', key, values[index]));
      if (native.g_mkdir_with_parents(settingsDirectory, 448) === 0 &&
          native.g_key_file_save_to_file(settings, settingsPath, null)) savedGeometry = signature;
    }
    if (!app.selfTest && native.g_key_file_load_from_file(settings, settingsPath, 0, null)) {
      const get = key => native.g_key_file_get_integer(settings, 'window', key, null);
      const width = get('width'), height = get('height');
      if (width >= 180 && height >= 60 && width <= 8192 && height <= 8192) {
        native.void.gtk_window_set_default_size(window, width, height);
        restoredPosition = [get('x'), get('y')];
      }
      app.state.top = get('top') === 1 && app.windowCapabilities.alwaysOnTop;
      native.void.gtk_window_set_keep_above(window, app.state.top);
    }
    if (app.windowCapabilities.restorePosition && !app.selfTest) {
      const display = native.ptr.gdk_display_get_default();
      const position = restoredPosition || [80, 80];
      const monitor = native.ptr.gdk_display_get_monitor_at_point(display, ...position);
      const area = new Int32Array(4), width = new Int32Array(1), height = new Int32Array(1);
      native.void.gdk_monitor_get_workarea(monitor, area.buffer);
      native.void.gtk_window_get_default_size(window, width.buffer, height.buffer);
      const frame = app.placeWindow([...position, width[0], height[0]], Array.from(area));
      restoredPosition = frame.slice(0, 2);
      native.void.gtk_window_set_default_size(window, frame[2], frame[3]);
    }
    const style = native.ptr.gtk_css_provider_new();
    let lastAppearance = JSON.stringify(theme);
    const css = () => `
      menuitem check { min-width: 12px; min-height: 12px; border: 1px solid currentColor; border-radius: 2px; }
      window.nicotine-dashboard { background: ${theme.background}; color: ${theme.text}; }
      label.network-empty { color: ${theme.muted}; font-size: 12px; }
      headerbar.nicotine-dashboard-header {
        background: ${theme.header}; background-image: none; color: ${theme.accent};
        min-height: 28px; padding: 2px 6px; border-bottom: 2px solid ${theme.accent};
        box-shadow: none;
      }
      headerbar.nicotine-dashboard-header label { font-size: 11px; font-weight: 700; letter-spacing: .4px; }
      headerbar.nicotine-dashboard-header button {
        background: transparent; background-image: none; border: 0;
        box-shadow: none; color: ${theme.text}; min-width: 24px; min-height: 24px; padding: 0;
      }
      headerbar.nicotine-dashboard-header button:hover { color: ${theme.accent}; background: ${theme.hover}; }
      button.nicotine-list-row {
        background: ${theme.surface}; background-image: none; color: ${theme.text};
        border: 1px solid ${theme.border}; border-radius: 9px; padding: 5px 8px;
        min-height: ${theme.rowHeight - 12}px; box-shadow: none; font-size: 12px;
      }
      button.nicotine-list-row:hover { background: ${theme.hover}; border-color: ${theme.muted}; }
      button.nicotine-list-row label.network-name { font-weight: 600; }
      button.nicotine-list-row label.network-detail { color: ${theme.muted}; font-size: 10px; }
      button.nicotine-list-row image { color: ${theme.accent}; }
      button.nicotine-list-row.signal-weak image { color: ${theme.weak}; }
      button.nicotine-list-connected {
        background: ${theme.connected}; border-color: ${theme.accent}; color: ${theme.connectedText};
      }
      button.nicotine-list-connected label.network-detail { color: ${theme.accent}; }
      button.nicotine-list-connected:hover { background: ${theme.connectedHover}; }
      button.nicotine-list-pending { background: ${theme.pending}; border-color: ${theme.pendingAccent}; }
      button.nicotine-list-pending label.network-detail, button.nicotine-list-pending image { color: ${theme.pendingAccent}; }
      button.nicotine-list-failed { border-color: ${theme.weak}; }
      button.nicotine-list-failed label.network-detail, button.nicotine-list-failed label.network-mark { color: ${theme.weak}; }
      button.nicotine-list-row:disabled { opacity: 1; }
      button.nicotine-list-row:focus { outline: 1px solid ${theme.pendingAccent}; outline-offset: -3px; }
      label.network-mark { color: ${theme.accent}; font-size: 16px; font-weight: 700; }
      window.nicotine-dashboard.nicotine-unavailable { background: ${theme.grayBackground}; }
      .nicotine-unavailable headerbar.nicotine-dashboard-header {
        background: ${theme.grayHeader}; color: ${theme.grayText}; border-color: ${theme.grayBorder};
      }
      button.nicotine-list-stale image, button.nicotine-list-stale.signal-weak image { color: ${theme.grayText}; }
      button.nicotine-list-stale label.network-detail { color: ${theme.grayText}; }
      button.nicotine-list-stale, .nicotine-unavailable button.nicotine-list-row {
        background: ${theme.graySurface}; border-color: ${theme.grayBorder}; color: ${theme.grayText};
      }
      .nicotine-unavailable button:focus { outline-color: ${theme.grayBorder}; }
      .nicotine-unavailable headerbar button:hover { background: ${theme.graySurface}; }
      .nicotine-unavailable button, .nicotine-unavailable button label, .nicotine-unavailable button image {
        color: ${theme.grayText};
      }
      .nicotine-unavailable button label.network-detail, .nicotine-unavailable label.network-empty { color: ${theme.grayMuted}; }
    `;
    app.check(native.gtk_css_provider_load_from_data(style, css(), -1n, null), 'Cannot load row styling');
    native.void.gtk_style_context_add_class(native.ptr.gtk_widget_get_style_context(window), 'nicotine-dashboard');
    native.void.gtk_style_context_add_class(native.ptr.gtk_widget_get_style_context(header), 'nicotine-dashboard-header');
    native.void.gtk_style_context_add_provider_for_screen(native.ptr.gdk_screen_get_default(), style, 600);
    // One callback serves all rows; row indices are passed as pointer-sized data.
    const clicked = Native.callback.void(null, null, (_, data) => app.choose(Number(Native.address(data))));
    signal(window, 'destroy', () => { app.window = null; closed = true; native.void.gtk_main_quit(); });
    native.u64.g_signal_connect_data(window, 'configure-event',
      Native.callback.i32(null, null, null, () => { saveSettings(); return 0; }),
      null, null, 0);
    return {
      render() {
        if (closed) return;
        const nextAppearance = JSON.stringify(theme);
        if (nextAppearance !== lastAppearance) {
          app.check(native.gtk_css_provider_load_from_data(style, css(), -1n, null), 'Cannot update row styling');
          lastAppearance = nextAppearance;
        }
        saveSettings();
        const status = app.status();
        if (status !== lastStatus) {
          native.void.gtk_widget_set_tooltip_text(hamburger, `Menu\n${status}`);
          lastStatus = status;
        }
        const empty = app.emptyMessage();
        if (empty !== lastEmpty) { native.void.gtk_label_set_text(emptyLabel, empty); lastEmpty = empty; }
        native.void.gtk_widget_set_visible(emptyLabel, !app.state.rows.length);
        native.void.gtk_widget_set_visible(scroll, Boolean(app.state.rows.length));
        if (lastStale !== app.state.stale) {
          const context = native.ptr.gtk_widget_get_style_context(window);
          if (app.state.stale) native.void.gtk_style_context_add_class(context, 'nicotine-unavailable');
          else native.void.gtk_style_context_remove_class(context, 'nicotine-unavailable');
          lastStale = app.state.stale;
        }
        // GTK emits activate even when code changes a checkbox. Restoring
        // settings must not dispatch an action and recursively render again.
        updatingMenu = true;
        try {
          native.void.gtk_menu_item_set_label(items.theme, app.settingsMenuLabel);
          for (const item of app.nativeMenuItems) {
            if (item.checked !== undefined) native.void.gtk_check_menu_item_set_active(items[item.id], item.checked);
          }
        } finally { updatingMenu = false; }
        const signature = JSON.stringify(app.state.rows.map(row => [row.id, app.rowTitle(row), app.rowAppearance(row)]));
        if (signature !== lastRows) {
          for (const button of buttons) native.void.gtk_widget_destroy(button);
          buttons = app.state.rows.map((row, index) => {
            const appearance = app.rowAppearance(row);
            const button = native.ptr.gtk_button_new();
            const signal = row.signal == null ? '' : ` · ${row.signal}%`;
            native.void.gtk_widget_set_tooltip_text(button, `${row.name}\n${appearance.detail}${signal}`);
            const cells = native.ptr.gtk_box_new(0, 10);
            const iconNames = ['none', 'weak', 'ok', 'excellent'];
            const icon = native.ptr.gtk_image_new_from_icon_name(
              `network-wireless-signal-${iconNames[app.signalLevel(row.signal)]}-symbolic`, 1);
            native.void.gtk_widget_set_size_request(icon, 22, -1);
            if (signal) native.void.gtk_widget_set_tooltip_text(icon, `Signal: ${row.signal}%`);
            native.void.gtk_box_pack_start(cells, icon, false, false, 0);
            const labels = native.ptr.gtk_box_new(1, 2);
            for (const [text, styleClass] of [[row.name, 'network-name'], [appearance.detail, 'network-detail']]) {
              const label = native.ptr.gtk_label_new(text);
              native.void.gtk_label_set_xalign(label, Native.f32(0));
              native.void.gtk_label_set_ellipsize(label, 3); // PANGO_ELLIPSIZE_END
              native.void.gtk_style_context_add_class(native.ptr.gtk_widget_get_style_context(label), styleClass);
              native.void.gtk_box_pack_start(labels, label, false, false, 0);
            }
            native.void.gtk_box_pack_start(cells, labels, true, true, 0);

            const mark = native.ptr.gtk_label_new(appearance.mark);
            native.void.gtk_style_context_add_class(native.ptr.gtk_widget_get_style_context(mark), 'network-mark');
            native.void.gtk_widget_set_size_request(mark, 22, -1);
            native.void.gtk_box_pack_end(cells, mark, false, false, 0);
            native.void.gtk_container_add(button, cells);
            const context = native.ptr.gtk_widget_get_style_context(button);
            native.void.gtk_style_context_add_provider(context, style, 600);
            native.void.gtk_style_context_add_class(context, 'nicotine-list-row');
            if (appearance.tone !== 'saved') native.void.gtk_style_context_add_class(context, 'nicotine-list-' + appearance.tone);
            if (appearance.level <= 1) native.void.gtk_style_context_add_class(context, 'signal-weak');
            native.void.gtk_box_pack_start(list, button, false, false, 0);
            native.u64.g_signal_connect_data(button, 'clicked', clicked,
              Native.pointer(BigInt(index)), null, 0);
            return button;
          });
          native.void.gtk_widget_show_all(list);
          lastRows = signature;
        }
        for (const button of buttons) native.void.gtk_widget_set_sensitive(button, !app.state.pending && !app.state.stale);
      },
      showThemeDialog(settings, select, edit) { return showThemeDialog(window, settings, select, edit); },
      showStatus(message) {
        const dialog = native.ptr.gtk_message_dialog_new.variadic(5)(window, 3, 0, 2, '%s', message);
        try {
          native.void.gtk_window_set_title(dialog, app.title);
          native.gtk_dialog_run(dialog);
        } finally { native.void.gtk_widget_destroy(dialog); }
      },
      setTop(enabled) {
        app.check(!enabled || app.windowCapabilities.alwaysOnTop, app.windowCapabilities.limitation);
        native.void.gtk_window_set_keep_above(window, enabled);
      },
      setStartup(enabled) { return startup.set(enabled); },
      testResize() { native.void.gtk_window_resize(window, 560, 520); },
      testChoose(index) { native.void.gtk_button_clicked(buttons[index]); },
      testMenu(action) { native.void.gtk_menu_item_activate(items[action]); },
      close() { if (!closed) { saveSettings(); native.void.gtk_widget_destroy(window); } },
      run() {
        const timer = native.u32.g_timeout_add(100,
          Native.callback.i32(null, () => { app.pollReload(); if (!app.reloadMonitor?.requested) app.tick(); return 1; }), null);
        app.check(timer, 'Cannot create GTK timer');
        try {
          restoreUntil = Date.now() + 500;
          if (restoredPosition) native.void.gtk_window_move(window, restoredPosition[0], restoredPosition[1]);
          native.void.gtk_widget_show_all(window);
          // Leave initial focus unset; Tab still reaches the menu normally.
          native.void.gtk_window_set_focus(window, null);
          if (restoredPosition) native.void.gtk_window_move(window, restoredPosition[0], restoredPosition[1]);
          native.void.gtk_main();
        } finally {
          native.void.g_source_remove(Native.u32(timer));
          if (!closed) native.void.gtk_widget_destroy(window);
          native.void.gtk_style_context_remove_provider_for_screen(native.ptr.gdk_screen_get_default(), style);
          native.void.g_object_unref(style);
          native.void.g_key_file_free(settings);
        }
      }
    };
  }
}
