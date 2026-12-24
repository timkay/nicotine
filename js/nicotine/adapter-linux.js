import { GtkAdapter } from './adapter-gtk.js';
import { QtAdapter } from './adapter-qt.js';
import { hasNativeSymbol } from './adapter.js';

// The exported class is the selected adapter, so apps can subclass it normally.
function selectLinuxAdapter() {
  if (hasNativeSymbol('libgtk-3.so.0', 'gtk_get_major_version')) return GtkAdapter;
  if (QtAdapter.available()) return QtAdapter;
  throw new Error('Neither GTK 3 nor the Nicotine Qt adapter is available');
}

// Importing class definitions on another OS must not probe Linux libraries.
export const LinuxAdapter = nicotine.platform === 'linux' ? selectLinuxAdapter() : GtkAdapter;
