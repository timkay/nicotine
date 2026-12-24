import { File } from '../file.js';
import { installGtkWindowParent } from '../window-parent-gtk.js';

export function run(model, parentApp = null) {
  const gtk = Native.library('libgtk-3.so.0');
  const objects = Native.library('libgobject-2.0.so.0');
  const glib = Native.library('libglib-2.0.so.0');
  if (!gtk.gtk_init_check(null, null)) throw Error('Cannot open the GTK Settings window.');
  const geometryPath = model.settings.storage.userDirectory() + '/settings-window.json';
  let geometry = null;
  try { geometry = JSON.parse(File.open(geometryPath).text()); } catch (_) {}
  const dialog = gtk.ptr.gtk_dialog_new();
  objects.ptr.g_object_ref_sink(dialog);
  const callbacks = [], rowCallbacks = [];
  let closeWindowParent, scopeNone = null;
  let closed = false, disposed = false, destroyed = false, handedOff = false;
  let refreshing = false, previous = '', body, timer = 0, refresh, pending = 0;
  const deferred = Native.callback.i32(null, () => { pending = 0; refresh(); return 0; });
  callbacks.push(deferred);
  const schedule = () => { if (!closed && !pending) pending = glib.u32.g_idle_add(deferred, null); };
  function connect(widget, signal, handler, rows = false) {
    const callback = Native.callback.void(null, null, handler);
    (rows ? rowCallbacks : callbacks).push(callback);
    objects.u64.g_signal_connect_data(widget, signal, callback, null, undefined, 0);
  }
  const box = () => gtk.ptr.gtk_box_new(1, 8);
  const append = (parent, child) => { gtk.void.gtk_box_pack_start(parent, child, false, false, 0); return child; };
  function label(parent, text) {
    const widget = append(parent, gtk.ptr.gtk_label_new(text));
    gtk.void.gtk_label_set_xalign(widget, 0.0);
    gtk.void.gtk_label_set_line_wrap(widget, true);
    gtk.void.gtk_label_set_max_width_chars(widget, 72);
    return widget;
  }
  function act(id, value) {
    if (closed || refreshing) return;
    model.act(id, value); schedule();
  }
  function saveGeometry() {
    const x = new Int32Array(1), y = new Int32Array(1), width = new Int32Array(1), height = new Int32Array(1);
    gtk.void.gtk_window_get_position(dialog, x.buffer, y.buffer);
    gtk.void.gtk_window_get_size(dialog, width.buffer, height.buffer);
    model.settings.storage.writeText(geometryPath, JSON.stringify({x:x[0],y:y[0],width:width[0],height:height[0]}) + '\n');
  }
  function dispose() {
    if (disposed) return;
    model.report?.close();
    disposed = true; closed = true; refreshing = true;
    closeWindowParent?.();
    if (timer) { glib.g_source_remove(timer); timer = 0; }
    if (pending) { glib.g_source_remove(pending); pending = 0; }
    if (!destroyed) { destroyed = true; gtk.void.gtk_widget_destroy(dialog); }
    if (scopeNone) { objects.void.g_object_unref(scopeNone); scopeNone = null; }
    objects.void.g_object_unref(dialog);
  }
  function close() {
    if (closed) return;
    try { saveGeometry(); }
    catch (error) { console.error('Settings window position: ' + error.message); }
    finally { dispose(); }
  }
  const session = {
    nativeReferences: {callbacks, rowCallbacks},
    get closed() { return closed; },
    show(section) {
      if (closed) return false;
      if (section) model.act('section', section);
      previous = ''; refresh();
      gtk.void.gtk_widget_show_all(dialog);
      gtk.void.gtk_window_present(dialog);
      return true;
    },
    close,
  };
  try {
    gtk.void.gtk_window_set_title(dialog, model.title);
    gtk.void.gtk_window_set_default_size(dialog, 620, 680);
    if (geometry && Number.isInteger(geometry.width) && Number.isInteger(geometry.height) && geometry.width >= 400 && geometry.height >= 300) {
      gtk.void.gtk_window_set_default_size(dialog, geometry.width, geometry.height);
      if (Number.isInteger(geometry.x) && Number.isInteger(geometry.y)) gtk.void.gtk_window_move(dialog, geometry.x, geometry.y);
    }
    const content = gtk.ptr.gtk_dialog_get_content_area(dialog);
    gtk.void.gtk_container_set_border_width(content, 16);
    gtk.void.gtk_box_set_spacing(content, 10);
    const header = append(content, gtk.ptr.gtk_box_new(0, 12));
    const search = gtk.ptr.gtk_search_entry_new();
    gtk.void.gtk_box_pack_start(header, search, false, false, 0);
    gtk.void.gtk_widget_set_size_request(search, 140, -1);
    gtk.void.gtk_entry_set_placeholder_text(search, 'Search settings');
    connect(search, 'search-changed', () => act('search', gtk.str.gtk_entry_get_text(search)));
    const scope = gtk.ptr.gtk_box_new(0, 4);
    gtk.void.gtk_box_set_center_widget(header, scope);
    const scopeLabel = append(scope, gtk.ptr.gtk_label_new('Apply to'));
    const scopeApp = append(scope, gtk.ptr.gtk_radio_button_new_with_label(null, model.owner?.title || 'This app'));
    const scopeAll = append(scope, gtk.ptr.gtk_radio_button_new_with_label_from_widget(scopeApp, 'All apps'));
    // GTK radio groups retain one active member. A non-displayed member lets
    // Overview show both visible choices disabled and unselected.
    scopeNone = gtk.ptr.gtk_radio_button_new_with_label_from_widget(scopeApp, '');
    objects.ptr.g_object_ref_sink(scopeNone);
    connect(scopeApp, 'toggled', () => {
      if (gtk.gtk_toggle_button_get_active(scopeApp)) act('scope', 'app');
    });
    connect(scopeAll, 'toggled', () => {
      if (gtk.gtk_toggle_button_get_active(scopeAll)) act('scope', 'all');
    });
    const columns = gtk.ptr.gtk_box_new(0, 16);
    gtk.void.gtk_box_pack_start(content, columns, true, true, 0);
    const navigation = append(columns, box());
    gtk.void.gtk_widget_set_size_request(navigation, 132, -1);
    const sectionButtons = new Map();
    for (const {id:name, title} of model.sections) {
      const button = append(navigation, gtk.ptr.gtk_toggle_button_new_with_label(title));
      sectionButtons.set(name, button);
      connect(button, 'clicked', () => {
        if (refreshing) return;
        model.act('section', name); previous = '';
        refreshing = true; gtk.void.gtk_entry_set_text(search, ''); refreshing = false;
        schedule();
      });
    }
    const scroll = gtk.ptr.gtk_scrolled_window_new(null, null);
    gtk.void.gtk_scrolled_window_set_policy(scroll, 2, 1);
    gtk.void.gtk_box_pack_start(columns, scroll, true, true, 0);
    const viewport = gtk.ptr.gtk_viewport_new(null, null);
    gtk.void.gtk_container_add(scroll, viewport);
    const status = label(content, '');
    refresh = () => {
      if (closed) return;
      let state;
      try { state = model.snapshot(); } catch (error) { gtk.void.gtk_label_set_text(status, error.message); return; }
      const serialized = JSON.stringify(state);
      if (serialized === previous) return;
      previous = serialized; refreshing = true;
      try {
        gtk.void.gtk_widget_set_sensitive(scopeLabel, state.scope?.enabled === true);
        gtk.void.gtk_widget_set_sensitive(scopeApp, state.scope?.appEnabled === true);
        gtk.void.gtk_widget_set_sensitive(scopeAll, state.scope?.allEnabled === true);
        const selectedScope = state.scope?.value === 'app' ? scopeApp
          : state.scope?.value === 'all' ? scopeAll : scopeNone;
        gtk.void.gtk_toggle_button_set_active(selectedScope, true);
        for (const [name, button] of sectionButtons) gtk.void.gtk_toggle_button_set_active(button, name === state.section && !state.query);
        if (body) gtk.void.gtk_widget_destroy(body);
        rowCallbacks.length = 0;
        body = box(); gtk.void.gtk_container_add(viewport, body);
        for (const row of state.rows) {
          if (row.type === 'separator') { append(body, gtk.ptr.gtk_separator_new(0)); continue; }
          if (row.type === 'label') { label(body, row.label); continue; }
          let widget;
          if (row.type === 'text') {
            label(body, row.label);
            widget = append(body, gtk.ptr.gtk_entry_new());
            gtk.void.gtk_entry_set_text(widget, row.value);
            // Commit on Enter; losing focus also commits before another action.
            const commit = () => {
              if (refreshing) return;
              const value = gtk.str.gtk_entry_get_text(widget);
              if (value !== row.value) act(row.id, value);
            };
            connect(widget, 'activate', commit, true);
            const focus = Native.callback.i32(null, null, null, () => { commit(); return 0; });
            rowCallbacks.push(focus);
            objects.u64.g_signal_connect_data(widget, 'focus-out-event', focus, null, undefined, 0);
          } else if (row.type === 'check') {
            widget = append(body, gtk.ptr.gtk_check_button_new_with_label(row.label));
            gtk.void.gtk_toggle_button_set_active(widget, !!row.value);
            gtk.void.gtk_toggle_button_set_inconsistent(widget, !!row.mixed);
            connect(widget, 'toggled', () => act(row.id, row.mixed || !!gtk.gtk_toggle_button_get_active(widget)), true);
          } else if (row.type === 'choice') {
            label(body, row.label); widget = append(body, gtk.ptr.gtk_combo_box_text_new());
            for (const option of row.options) gtk.void.gtk_combo_box_text_append(widget, option.value, option.label);
            gtk.gtk_combo_box_set_active_id(widget, row.value);
            connect(widget, 'changed', () => act(row.id, gtk.str.gtk_combo_box_get_active_id(widget)), true);
          } else {
            widget = append(body, gtk.ptr.gtk_button_new_with_label(row.label));
            if (row.id === 'restore') {
              const provider = gtk.ptr.gtk_css_provider_new();
              const css = 'button { color: #b34a4a; background: white; background-image: none; }';
              gtk.gtk_css_provider_load_from_data(provider, css, -1n, null);
              gtk.void.gtk_style_context_add_provider(gtk.ptr.gtk_widget_get_style_context(widget), provider, 600);
              objects.void.g_object_unref(provider);
            }
            connect(widget, 'clicked', () => {
              if (row.id !== 'quit-all') { act(row.id); return; }
              const confirmation = model.confirmation();
              const question = gtk.ptr.gtk_message_dialog_new.variadic(5)(dialog, 1, 2, 0, '%s', confirmation.text);
              gtk.ptr.gtk_dialog_add_button(question, 'Cancel', 0);
              gtk.void.gtk_window_set_title(question, confirmation.title);
              gtk.ptr.gtk_dialog_add_button(question, confirmation.button, 1);
              const accepted = gtk.gtk_dialog_run(question) === 1;
              gtk.void.gtk_widget_destroy(question);
              if (accepted) act(confirmation.action, confirmation.keys);
            }, true);
          }
          gtk.void.gtk_widget_set_sensitive(widget, row.enabled !== false);
        }
        if (!state.rows.length) label(body, 'No settings match your search.');
        gtk.void.gtk_label_set_text(status, state.error || state.notice);
        gtk.void.gtk_widget_show_all(body);
      } finally { refreshing = false; }
    }
    gtk.ptr.gtk_dialog_add_button(dialog, 'Close', 0);
    refresh();
    const tick = Native.callback.i32(null, () => { refresh(); return 1; });
    callbacks.push(tick); timer = glib.u32.g_timeout_add(1000, tick, null);
    if (parentApp) {
      gtk.void.gtk_window_set_transient_for(dialog, parentApp.window);
      gtk.void.gtk_window_set_destroy_with_parent(dialog, true);
      connect(dialog, 'response', close);
      connect(dialog, 'destroy', () => { destroyed = true; dispose(); });
    } else {
      closeWindowParent = installGtkWindowParent({
        windowParent:model.owner?.windowParent,
        guarded:handler => handler,
        check(value, message) { if (!value) throw Error(message); },
      }, dialog);
    }
    gtk.void.gtk_widget_show_all(dialog);
    if (parentApp) { handedOff = true; return session; }
    gtk.gtk_dialog_run(dialog);
    saveGeometry();
  } finally {
    if (!handedOff) dispose();
  }
}
