import { desktopCommand } from './desktop-entry.js';
import { File } from './file.js';
import { applicationCommand } from './process.js';
import { utf8 } from './text.js';

// Shells resolve taskbar icons through an application ID and a desktop entry.
// A pixbuf alone works on some X11 desktops but is insufficient on Wayland.
export function registerAppIcon(app, bytes = File.icon(), {desktopId, windowClass} = {}) {
  const glib = Native.library('libglib-2.0.so.0');
  if (!app || app.selfTest) return;
  const id = desktopId || `com.thingcontrol.${app.id}`;
  if (!/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)+$/.test(id)) return;
  const wmClass = windowClass || id;
  // Keep an existing icon name when its artwork is unchanged. Rewriting the
  // launcher on every rebuild can disrupt the shell's window association.
  let iconName = `${id}-${String(app.version || '0').replace(/[^a-zA-Z0-9_.-]/g, '_')}`;
  const libc = Native.library('libc.so.6');
  const home = libc.str.getenv('HOME');
  const data = libc.str.getenv('XDG_DATA_HOME') || `${home}/.local/share`;
  // Icon themes use the directory's declared size when choosing/scaling images.
  // File.icon() is PNG; IHDR stores its actual dimensions at bytes 16 and 20.
  const png = new DataView(bytes), size = `${png.getUint32(16)}x${png.getUint32(20)}`;
  const icons = `${data}/icons/hicolor/${size}/apps`, applications = `${data}/applications`;
  for (const path of [icons, applications]) {
    if (glib.i32.g_mkdir_with_parents(path, 448)) throw Error(`Cannot create ${path}`);
  }
  const desktop = `${applications}/${id}.desktop`;
  let icon, iconChanged = false;

  // Preserve existing Open With registrations and other desktop entry fields.
  const key = glib.ptr.g_key_file_new();
  try {
    const exists = glib.i32.g_key_file_load_from_file(key, desktop, 0, null);
    let changed = !exists;
    const get = name => {
      const value = glib.ptr.g_key_file_get_string(key, 'Desktop Entry', name, null);
      if (Native.isNull(value)) return '';
      try {
        const bytes = new ArrayBuffer(Number(libc.u64.strlen(value)));
        libc.void.memcpy(bytes, value, BigInt(bytes.byteLength));
        return utf8(bytes);
      } finally { glib.void.g_free(value); }
    };
    const set = (name, value) => {
      if (get(name) === value) return;
      glib.void.g_key_file_set_string(key, 'Desktop Entry', name, value);
      changed = true;
    };
    const previousIcon = exists ? get('Icon') : '';
    let iconMatches = false;
    if (previousIcon.startsWith(id + '-') && /^[a-zA-Z0-9_.-]+$/.test(previousIcon)) {
      try {
        const previous = new Uint8Array(File.open(`${icons}/${previousIcon}.png`).bytes());
        const current = new Uint8Array(bytes);
        if (previous.length === current.length && previous.every((value, index) => value === current[index])) {
          iconName = previousIcon;
          iconMatches = true;
        }
      } catch (_) { /* A missing previous icon must be recreated. */ }
    }
    icon = `${icons}/${iconName}.png`;
    if (!iconMatches) {
      if (!glib.i32.g_file_set_contents(icon, bytes, BigInt(bytes.byteLength), null))
        throw Error(`Cannot write ${icon}`);
      iconChanged = true;
    }
    const name = exists ? get('Name') : '';
    const owned = exists && get('StartupWMClass') === wmClass &&
      (name === app.title || name === `${app.id}-app`);
    // GIO rejects entries whose executable disappeared during an output-folder
    // migration. Repair our own entries while retaining Open With field codes.
    const gio = Native.library('libgio-2.0.so.0');
    const info = exists ? gio.ptr.g_desktop_app_info_new_from_filename(desktop) : null;
    const invalid = Native.isNull(info);
    if (!invalid) Native.library('libgobject-2.0.so.0').void.g_object_unref(info);
    const managed = !exists || (owned && (invalid || name === `${app.id}-app`)) ||
      glib.i32.g_key_file_get_boolean(key, 'Desktop Entry', 'X-Nicotine-IconEntry', null);
    if (managed) {
      // Consume literal %% pairs before looking for actual Open With placeholders.
      const fields = (get('Exec').match(/%[%fFuUick]/g) || []).filter(field => field !== '%%');
      const command = applicationCommand();
      set('Type', 'Application'); set('Name', app.title);
      set('Exec', [desktopCommand(command), ...fields].join(' '));
      set('Terminal', 'false');
      set('X-Nicotine-IconEntry', 'true');
    }
    // A hidden registration is not a normal app launcher: shells may omit it
    // from their application registry and therefore offer no pin action.
    if (managed || owned) set('NoDisplay', 'false');
    set('Icon', iconName); set('StartupWMClass', wmClass);
    if (changed && !glib.i32.g_key_file_save_to_file(key, desktop, null)) throw Error(`Cannot write ${desktop}`);
  } finally { glib.void.g_key_file_free(key); }
  // Icon theme watchers observe the theme directory, not every existing image.
  // Notify other desktop processes after replacing bundled artwork.
  if (iconChanged && libc.utimensat(-100, `${data}/icons/hicolor`, null, 0))
    throw Error('Cannot refresh the application icon theme');
  return {id, name: iconName, path: icon};
}

export function setWindowIcon(window, app) {
  try {
    const gtk = Native.library('libgtk-3.so.0'), gio = Native.library('libgio-2.0.so.0');
    const glib = Native.library('libglib-2.0.so.0'), gobject = Native.library('libgobject-2.0.so.0');
    const pixbuf = Native.library('libgdk_pixbuf-2.0.so.0');
    const bytes = File.icon();
    try {
      const icon = app.sessionMode ? app.parent?.registeredIcon : registerAppIcon(app, bytes);
      if (icon) {
        app.registeredIcon = icon;
        if (!app.sessionMode) glib.void.g_set_prgname(icon.id);
        gtk.void.gtk_window_set_wmclass(window, icon.id, icon.id);
        gtk.void.gtk_window_set_icon_name(window, icon.name);
      }
    }
    catch (error) { console.error('Cannot register taskbar icon:', String(error.message || error)); }
    const storage = glib.ptr.g_bytes_new(bytes, BigInt(bytes.byteLength));
    const stream = gio.ptr.g_memory_input_stream_new_from_bytes(storage);
    const image = pixbuf.ptr.gdk_pixbuf_new_from_stream(stream, null, null);
    if (!Native.isNull(image)) { gtk.void.gtk_window_set_icon(window, image); gobject.void.g_object_unref(image); }
    gobject.void.g_object_unref(stream); glib.void.g_bytes_unref(storage);
  } catch (error) { console.error('Cannot load app icon:', String(error.message || error)); }
}
