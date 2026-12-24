import { menuLabels } from '../menu-model.js';

export function installUpdateMenu(app, gtk, menu, position) {
  const widget = gtk.ptr.gtk_menu_item_new_with_label(menuLabels.updateAvailable);
  gtk.void.gtk_menu_shell_insert(menu, widget, position);
  gtk.void.gtk_widget_set_no_show_all(widget, true);
  gtk.u64.g_signal_connect_data(widget, 'activate', Native.callback.void(null, null, () => {
    if (!app.updateMenuItems.length) return;
    gtk.void.gtk_menu_popdown(menu);
    app.updateAction('updates');
  }), null, null, 0);
  app.refreshUpdateMenu = () => gtk.void.gtk_widget_set_visible(widget, !!app.updateMenuItems.length);
  app.refreshUpdateMenu();
}
