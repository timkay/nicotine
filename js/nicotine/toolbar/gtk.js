// Native counterpart of the shared HTML toolbar. Reparent the existing menu
// control so actions, checkmarks and accessibility remain owned by the app.
export class GtkDockToolbar {
  constructor(gtk, header, menuButton) {
    this.gtk = gtk;
    this.header = header;
    this.menuButton = menuButton;
    this.widget = gtk.ptr.gtk_box_new(0, 8);
    gtk.void.gtk_widget_set_no_show_all(this.widget, true);
    gtk.void.gtk_widget_set_margin_start(this.widget, 12);
    gtk.void.gtk_widget_set_margin_end(this.widget, 12);
    gtk.void.gtk_widget_set_margin_top(this.widget, 4);
    gtk.void.gtk_widget_set_margin_bottom(this.widget, 4);
    gtk.void.gtk_widget_set_size_request(menuButton, 32, 32);
    this.context = gtk.ptr.gtk_widget_get_style_context(menuButton);
    const css = gtk.ptr.gtk_css_provider_new();
    gtk.gtk_css_provider_load_from_data(css,
      '.nicotine-docked-menu { min-width: 22px; min-height: 22px; padding: 4px; margin: 0; border-radius: 5px; }', -1n, null);
    gtk.void.gtk_style_context_add_provider(this.context, css, 600);
    gtk.void.g_object_unref(css);
  }
  setDocked(docked) {
    if (this.docked === docked) return;
    const g = this.gtk, button = this.menuButton;
    g.void.g_object_ref(button);
    g.void.gtk_container_remove(g.ptr.gtk_widget_get_parent(button), button);
    if (docked) {
      g.void.gtk_box_pack_end(this.widget, button, false, false, 0);
      g.void.gtk_style_context_add_class(this.context, 'nicotine-docked-menu');
      g.void.gtk_widget_show(this.widget);
    } else {
      g.void.gtk_header_bar_pack_start(this.header, button);
      g.void.gtk_style_context_remove_class(this.context, 'nicotine-docked-menu');
      g.void.gtk_widget_hide(this.widget);
    }
    g.void.g_object_unref(button);
    this.docked = docked;
  }
}
