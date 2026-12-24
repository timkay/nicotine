import { menuCheckboxStyle } from '../menu-gtk.js';
import { menuMessage } from './document.js';
import { keepMenuOpen } from '../menu-keep-open-gtk.js';

export class GtkTitlebarMenu {
  constructor(app, gtk, window, header, evaluate) {
    menuCheckboxStyle(gtk);
    this.gtk = gtk;
    this.evaluate = evaluate;
    this.items = [];
    if (header) {
      this.button = gtk.ptr.gtk_menu_button_new();
      const icon = gtk.ptr.gtk_image_new_from_icon_name('open-menu-symbolic', 1);
      const overlay = gtk.ptr.gtk_overlay_new();
      this.updateDot = gtk.ptr.gtk_label_new('');
      gtk.void.gtk_label_set_markup(this.updateDot, '<span foreground="#d88a00" size="small">●</span>');
      gtk.void.gtk_widget_set_halign(this.updateDot, 2); // GTK_ALIGN_END
      gtk.void.gtk_widget_set_valign(this.updateDot, 1); // GTK_ALIGN_START
      gtk.void.gtk_widget_set_no_show_all(this.updateDot, true);
      gtk.void.gtk_container_add(overlay, icon);
      gtk.void.gtk_overlay_add_overlay(overlay, this.updateDot);
      gtk.void.gtk_widget_show(icon);
      gtk.void.gtk_widget_show(overlay);
      gtk.void.gtk_button_set_image(this.button, overlay);
      gtk.void.gtk_button_set_always_show_image(this.button, true);
      gtk.void.gtk_widget_set_tooltip_text(this.button, 'Application menu');
      gtk.void.atk_object_set_name(gtk.ptr.gtk_widget_get_accessible(this.button), 'Application menu');
      gtk.void.gtk_widget_set_no_show_all(this.button, true);
      gtk.void.gtk_header_bar_pack_start(header, this.button);
    }
    this.menu = gtk.ptr.gtk_menu_new();
    if (this.button) gtk.void.gtk_menu_button_set_popup(this.button, this.menu);
    keepMenuOpen(gtk, this.menu, selected => {
      const index = this.items.findIndex(item => Native.address(item) === Native.address(selected));
      const entry = this.entries?.[index];
      if (!entry?.keepOpen) return false;
      if (entry.enabled) evaluate(`window.nicotineTitlebar.activate(${entry.index})`);
      return true;
    });
    this.handler = Native.callback.void(null, null, app.guarded((_, data) => {
      if (this.updating) return;
      gtk.void.gtk_menu_popdown(this.menu);
      evaluate(`window.nicotineTitlebar.activate(${Number(Native.address(data)) - 1})`);
    }));
    const key = Native.callback.i32(null, null, null, app.guarded((_, event) => {
      if (!this.items.length || !this.button) return 0;
      const value = new Uint32Array(1);
      gtk.gdk_event_get_keyval(event, value.buffer);
      if (![0xffc7, 0xff67].includes(value[0])) return 0;
      gtk.void.gtk_menu_popup_at_widget(this.menu, this.button, 7, 1, event);
      return 1;
    }, 0));
    gtk.u64.g_signal_connect_data(window, 'key-press-event', key, null, undefined, 0);
  }
  openAt(widget, rect = null) {
    if (!this.items.length) return;
    if (rect) {
      const bounds = new Int32Array(rect);
      const right = rect[0] + rect[2] / 2 > this.gtk.gtk_widget_get_allocated_width(widget) / 2;
      this.gtk.void.gtk_menu_popup_at_rect(this.menu, this.gtk.ptr.gtk_widget_get_window(widget), bounds.buffer, right ? 9 : 7, right ? 3 : 1, null);
    } else this.gtk.void.gtk_menu_popup_at_widget(this.menu, widget, 1, 1, null);
  }
  receive(text) {
    const entries = menuMessage(text);
    if (entries === null) return false;
    const g = this.gtk;
    this.entries = entries;
    const update = entries.find(entry => entry.attention);
    if (this.button) {
      if (update) g.void.gtk_widget_show(this.updateDot);
      else g.void.gtk_widget_hide(this.updateDot);
      g.void.gtk_widget_set_tooltip_text(this.button, update ? update.label : 'Application menu');
      g.void.atk_object_set_name(g.ptr.gtk_widget_get_accessible(this.button), update ? 'Application menu — ' + update.label : 'Application menu');
    }
    this.updating = true;
    for (const item of this.items) g.void.gtk_widget_destroy(item);
    this.items = entries.map(entry => {
      const item = entry.separator ? g.ptr.gtk_separator_menu_item_new() : entry.checked === null
        ? g.ptr.gtk_menu_item_new_with_label(entry.label) : g.ptr.gtk_check_menu_item_new_with_label(entry.label);
      g.void.gtk_menu_shell_append(this.menu, item);
      if (!entry.separator) {
        if (entry.checked !== null) g.void.gtk_check_menu_item_set_active(item, entry.checked);
        if (entry.attention) {
          const label = entry.label.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
          g.void.gtk_label_set_markup(g.ptr.gtk_bin_get_child(item), label + '  <span foreground="#d88a00" size="small">●</span>');
        }
        g.void.gtk_widget_set_sensitive(item, entry.enabled);
        g.u64.g_signal_connect_data(item, 'activate', this.handler, Native.pointer(BigInt(entry.index + 1)), undefined, 0);
      }
      return item;
    });
    this.updating = false;
    g.void.gtk_widget_show_all(this.menu);
    if (this.button) {
      g.void.gtk_widget_set_no_show_all(this.button, false);
      g.void.gtk_widget_show_all(this.button);
    }
    this.evaluate('window.nicotineTitlebar.attached(' + !!this.button + ')');
    return true;
  }
}
