import { GtkWebViewAdapter } from '../../webview-gtk.js';
export class Adapter extends GtkWebViewAdapter {
  attachParent(child,parent) {
    Native.library('libgtk-3.so.0').void.gtk_window_set_transient_for(child.window,parent.window);
  }
}
