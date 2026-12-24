import { encodeText } from '../encode-text.js';

// GNOME can accept XGrabKeyboard while continuing to intercept shortcuts.
// Give the specified window class an explicit compositor grant. Preserve
// the user's existing rules, including denies; the grant is persistent.
const checked = new Set();
function grantGnomeKeyboard(identity) {
  if (checked.has(identity)) return;
  const gio = Native.library('libgio-2.0.so.0');
  const glib = Native.library('libglib-2.0.so.0');
  const source = gio.ptr.g_settings_schema_source_get_default();
  if (Native.isNull(source)) { checked.add(identity); return; }
  const schema = gio.ptr.g_settings_schema_source_lookup(source, 'org.gnome.mutter.wayland', 1);
  if (Native.isNull(schema)) { checked.add(identity); return; }
  gio.void.g_settings_schema_unref(schema);
  const settings = gio.ptr.g_settings_new('org.gnome.mutter.wayland');
  const value = gio.ptr.g_settings_get_value(settings, 'xwayland-grab-access-rules');
  try {
    const rules = [];
    const count = Number(glib.u64.g_variant_n_children(value));
    for (let index = 0; index < count; index++) {
      const child = glib.ptr.g_variant_get_child_value(value, BigInt(index));
      try { rules.push(glib.str.g_variant_get_string(child, null)); }
      finally { glib.void.g_variant_unref(child); }
    }
    if (!rules.includes(identity)) {
      const strings = [...rules, identity].map(rule => encodeText(rule + '\0'));
      const pointers = new BigUint64Array(strings.length + 1);
      strings.forEach((text, index) => { pointers[index] = Native.address(text); });
      if (!gio.g_settings_set_strv(settings, 'xwayland-grab-access-rules', pointers.buffer))
        throw Error('GNOME did not grant keyboard priority');
      gio.void.g_settings_sync();
    }
    checked.add(identity);
  } finally {
    glib.void.g_variant_unref(value);
    Native.library('libgobject-2.0.so.0').void.g_object_unref(settings);
  }
}
export function prepareKeyboardPriority(x, display, window, instance, identity) {
  const className = encodeText(instance + '\0' + identity + '\0');
  x.XChangeProperty(display, window, x.u64.XInternAtom(display, 'WM_CLASS', 0),
    31n, 8, 0, className, className.byteLength); // XA_STRING, PropModeReplace
  x.XFlush(display);
  grantGnomeKeyboard(identity);
}
