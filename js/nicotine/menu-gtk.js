// Some GTK themes hide the unchecked menu indicator; keep both states visible.
export function menuCheckboxStyle(gtk) {
  const css = 'menuitem check { min-width: 12px; min-height: 12px; border: 1px solid currentColor; border-radius: 2px; }';
  const provider = gtk.ptr.gtk_css_provider_new();
  gtk.gtk_css_provider_load_from_data(provider, css, -1n, null);
  gtk.void.gtk_style_context_add_provider_for_screen(gtk.ptr.gdk_screen_get_default(), provider, 600);
  gtk.void.g_object_unref(provider);
}
