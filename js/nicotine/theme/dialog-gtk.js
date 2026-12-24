// A separate titled native window can be moved outside even a small parent app.
export function showThemeDialog(owner, settings, select, edit) {
  const gtk = Native.library('libgtk-3.so.0'), signals = Native.library('libgobject-2.0.so.0');
  const dialog = gtk.ptr.gtk_dialog_new();
  signals.ptr.g_object_ref_sink(dialog);
  const callbacks = [];
  const connect = (widget, signal, handler) => {
    const callback = Native.callback.void(null, null, handler);
    callbacks.push(callback);
    signals.u64.g_signal_connect_data(widget, signal, callback, null, null, 0);
  };
  try {
    gtk.void.gtk_window_set_title(dialog, 'Theme');
    // GNOME attaches MODAL_DIALOG windows to their owners. NORMAL stays independently movable.
    gtk.void.gtk_window_set_type_hint(dialog, 0);
    gtk.void.gtk_window_set_transient_for(dialog, owner);
    gtk.void.gtk_window_set_modal(dialog, true);
    gtk.void.gtk_window_set_destroy_with_parent(dialog, true);
    const box = gtk.ptr.gtk_dialog_get_content_area(dialog);
    gtk.void.gtk_container_set_border_width(box, 16);
    gtk.void.gtk_box_pack_start(box, gtk.ptr.gtk_label_new('Default follows Themes in Settings'), false, false, 8);
    const choice = gtk.ptr.gtk_combo_box_text_new();
    for (const item of settings.choices) gtk.void.gtk_combo_box_text_append_text(choice, item.label);
    gtk.void.gtk_combo_box_set_active(choice, settings.choices.findIndex(item => item.value === settings.choice));
    gtk.void.gtk_box_pack_start(box, choice, false, false, 8);
    const error = gtk.ptr.gtk_label_new('');
    gtk.void.gtk_box_pack_start(box, error, false, false, 4);
    connect(choice, 'changed', () => {
      try { select(settings.choices[gtk.gtk_combo_box_get_active(choice)].value); }
      catch (failure) { gtk.void.gtk_label_set_text(error, failure.message); }
    });
    gtk.ptr.gtk_dialog_add_button(dialog, 'Edit themes…', 2);
    gtk.ptr.gtk_dialog_add_button(dialog, 'Close', 0);
    gtk.void.gtk_widget_show_all(dialog);
    // Edit is an action, not a reason to dismiss the chooser.
    while (gtk.gtk_dialog_run(dialog) === 2) edit();
  } finally { gtk.void.gtk_widget_destroy(dialog); signals.void.g_object_unref(dialog); }
}
