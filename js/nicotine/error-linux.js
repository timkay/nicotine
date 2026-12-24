import { errorDescription } from './error-description.js';
import { nativeArguments, restartArguments } from './process.js';
import { launch } from './process-linux.js';

// This dialog does not depend on the failing app's drawing or web engine.
export function showError({title, message, command = '', packages = [], restartComputer = false, owner, onRestart}) {
  let gtkFailure = 'GTK could not open the display';
  try {
    const gtk = Native.library('libgtk-3.so.0');
    if (gtk.gtk_init_check(null, null)) {
      const dialog = gtk.ptr.gtk_dialog_new();
      let asynchronous = false;
      try {
        gtk.void.gtk_window_set_title(dialog, title);
        gtk.void.gtk_window_set_modal(dialog, owner ? 0 : 1);
        if (owner?.window) {
          gtk.void.gtk_window_set_transient_for(dialog, owner.window);
          gtk.void.gtk_window_set_destroy_with_parent(dialog, 1);
        }
        gtk.void.gtk_window_set_keep_above(dialog, 1);
        gtk.void.gtk_window_set_position(dialog, 1); // GTK_WIN_POS_CENTER
        gtk.void.gtk_window_set_default_size(dialog, 600, 220);
        gtk.void.gtk_window_set_resizable(dialog, 1);
        const content = gtk.ptr.gtk_dialog_get_content_area(dialog);
        gtk.void.gtk_container_set_border_width(content, 20);
        const label = gtk.ptr.gtk_label_new(message); // Plain text, never markup.
        gtk.void.gtk_label_set_line_wrap(label, 1);
        gtk.void.gtk_label_set_max_width_chars(label, 76);
        gtk.void.gtk_label_set_selectable(label, 1); // Allow copying repair commands.
        gtk.void.gtk_label_set_xalign(label, Native.f32(0));
        gtk.void.gtk_label_set_line_wrap_mode(label, 2); // Wrap long paths too.
        gtk.void.gtk_widget_set_valign(label, 1); // GTK_ALIGN_START
        const scroll = gtk.ptr.gtk_scrolled_window_new(null, null);
        gtk.void.gtk_scrolled_window_set_policy(scroll, 2, 1);
        gtk.void.gtk_container_add(scroll, label);
        gtk.void.gtk_box_pack_start(content, scroll, 1, 1, 0);
        const libc = Native.library('libc.so.6');
        const gdk = Native.library('libgdk-3.so.0');
        const canInstall = packages.length && libc.access('/usr/bin/apt', 1) === 0
          && libc.access('/usr/bin/x-terminal-emulator', 1) === 0;
        gtk.ptr.gtk_dialog_add_button(dialog, command ? 'Copy command' : 'Copy error', 1);
        if (canInstall) gtk.ptr.gtk_dialog_add_button(dialog, 'Install…', 2);
        const rebootTool = '/usr/bin/gnome-session-quit';
        const canRestart = !restartComputer || libc.access(rebootTool, 1) === 0 &&
          /(?:^|:)GNOME(?:$|:)/i.test(libc.str.getenv('XDG_CURRENT_DESKTOP') || '');
        const restartLabel = restartComputer ? 'Restart computer…' : 'Restart';
        if (canRestart) gtk.ptr.gtk_dialog_add_button(dialog, restartLabel, 3);
        gtk.ptr.gtk_dialog_add_button(dialog, 'Close', -7); // GTK_RESPONSE_CLOSE
        const header = gtk.ptr.gtk_header_bar_new(), menuButton = gtk.ptr.gtk_menu_button_new();
        gtk.void.gtk_header_bar_set_title(header, title);
        gtk.void.gtk_header_bar_set_show_close_button(header, true);
        gtk.void.gtk_window_set_titlebar(dialog, header);
        gtk.void.gtk_button_set_label(menuButton, '☰');
        gtk.void.gtk_widget_set_tooltip_text(menuButton, 'Application menu');
        gtk.void.gtk_header_bar_pack_start(header, menuButton);
        const menu = gtk.ptr.gtk_menu_new(), g = Native.library('libgobject-2.0.so.0');
        for (const [label, response] of [[command ? 'Copy command' : 'Copy error', 1], ...(canRestart ? [[restartLabel, 3]] : []), ['Quit', -7]]) {
          const item = gtk.ptr.gtk_menu_item_new_with_label(label);
          const callback = Native.callback.void(null, null, () => {
            gtk.void.gtk_menu_popdown(menu);
            gtk.void.gtk_dialog_response(dialog, response);
          });
          g.u64.g_signal_connect_data(item, 'activate', callback, null, undefined, 0);
          gtk.void.gtk_menu_shell_append(menu, item);
        }
        gtk.void.gtk_widget_show_all(menu);
        gtk.void.gtk_menu_button_set_popup(menuButton, menu);
        gtk.void.gtk_dialog_set_default_response(dialog, -7);
        function respond(action) {
          try {
            if (action === 1) {
              const clipboard = gtk.ptr.gtk_clipboard_get(gdk.ptr.gdk_atom_intern('CLIPBOARD', 0));
              gtk.void.gtk_clipboard_set_text(clipboard, command || message, -1);
              gtk.void.gtk_clipboard_store(clipboard);
            } else if (action === 2 && canInstall) {
              launch(['/usr/bin/x-terminal-emulator', '-e', 'sudo', 'apt', 'install', ...packages]);
              gtk.void.gtk_label_set_text(label, message + '\n\nThe installer is open in a terminal. When it finishes, click Restart.');
            } else if (action === 3 && canRestart) {
              // GNOME owns the confirmation and honors session inhibitors.
              if (restartComputer) launch([rebootTool, '--reboot']);
              else if (onRestart) onRestart();
              else if (owner) owner.restartApplication();
              else launch(restartArguments());
              return true;
            } else return true;
          } catch (error) {
            gtk.void.gtk_label_set_text(label, message + '\n\n' + String(error.message || error));
          }
        }
        if (owner) {
          // The main loop is already running. A nested gtk_dialog_run from a
          // socket callback would hold that callback until the dialog closes.
          const response = Native.callback.void(null, 0, null, (_dialog, action) => {
            if (respond(action)) gtk.void.gtk_widget_destroy(dialog);
          });
          g.u64.g_signal_connect_data(dialog, 'response', response, null, undefined, 0);
        }
        gtk.void.gtk_widget_realize(dialog);
        const surface = owner?.adapter.errorParentSurface?.(owner);
        if (surface && !Native.isNull(surface))
          gdk.void.gdk_window_set_transient_for(gtk.ptr.gtk_widget_get_window(dialog), surface);
        gtk.void.gtk_widget_show_all(dialog);
        gtk.void.gtk_window_present(dialog);
        asynchronous = !!owner;
        if (!asynchronous) while (!respond(gtk.gtk_dialog_run(dialog))) {}
      } finally { if (!asynchronous) gtk.void.gtk_widget_destroy(dialog); }
      return;
    }
  } catch (error) { gtkFailure = errorDescription(error); }

  // KDE installations can supply a dialog without QML or Qt WebEngine.
  // Pass text as argv, never as a shell command.
  const restartPrompt = !owner && typeof onRestart === 'function';
  const args = ['kdialog', '--title', title, ...(restartPrompt
    ? ['--yes-label', 'Restart', '--no-label', 'Close', '--warningyesno']
    : ['--error']), message];
  try {
    // An open fallback dialog must not block the owner's event loop and heartbeat.
    if (owner) return launch(args);
    const glib = Native.library('libglib-2.0.so.0');
    const argv = nativeArguments(args);
    const status = new Int32Array(1);
    if (!glib.g_spawn_sync(null, argv.pointers.buffer, null, 4, null, null, null, null, status.buffer, null))
      throw Error('kdialog failed to display the error');
    // GLib returns a POSIX wait status. Exit code 1 is the negative response.
    if (restartPrompt && status[0] === (1 << 8)) return;
    if (status[0] !== 0) throw Error('kdialog failed to display the error');
    if (restartPrompt) onRestart();
  } catch (error) {
    throw new Error('Could not show the GTK error dialog: ' + gtkFailure + '\n' + errorDescription(error));
  }
}
