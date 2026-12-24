import {pumpJobs} from './pump-jobs.js';
import { decodeStrictUTF8 } from '../utf8.js';
import {installGtkDock, installGtkDockHost} from './dock/gtk.js';
import { presentGtkWindow } from './gtk-activation.js';
import { GtkStyledWindow, gtkOuterResize } from './styled-window/gtk.js';
import { GtkWebViewDiagnostics } from './diagnostics/gtk.js';
import { titlebarDocument } from './titlebar-menu/document.js';
import { GtkTitlebarMenu } from './titlebar-menu/gtk.js';
import { GtkAdapter } from './adapter-gtk.js';
import { setWindowIcon } from './icon-linux.js';
import { HyprlandPosition } from './hyprland-position.js';
import { installGtkWindowParent } from './window-parent-gtk.js';
import { receiveClipboardImage } from './clipboard-image-gtk.js';

// GTK + WebKitGTK for local documents and ordinary web content. No GUI C shim.
export class GtkWebViewAdapter extends GtkAdapter {
  toggleMaximize(app) {
    const gtk = Native.library('libgtk-3.so.0');
    if (gtk.gtk_window_is_maximized(app.window)) gtk.void.gtk_window_unmaximize(app.window);
    else gtk.void.gtk_window_maximize(app.window);
  }
  runWebView(app) {
    const gtk = Native.library('libgtk-3.so.0');
    const webkit = Native.library('libwebkit2gtk-4.1.so.0');
    const jsc = Native.library('libjavascriptcoregtk-4.1.so.0');
    const glib = Native.library('libglib-2.0.so.0'), gobject = Native.library('libgobject-2.0.so.0');
    app.check(gtk.gtk_init_check(null, null), 'No desktop display is available.');
    // Resolve before creating a window, so a missing engine gets the error dialog.
    const profile = app.browserProfile;
    const isolated = profile.option !== false || app.engineTest || app.uiTest;
    const lease = isolated ? profile.acquire('gtk', () => {
      if (profile.ephemeral || app.engineTest || app.uiTest) return webkit.ptr.webkit_web_context_new_ephemeral();
      app.mkdir(profile.directory);
      const manager = webkit.ptr.webkit_website_data_manager_new.variadic(1)(
        'base-data-directory', profile.directory, 'base-cache-directory', profile.cache, null);
      try {
        const context = webkit.ptr.webkit_web_context_new_with_website_data_manager(manager);
        const cookies = webkit.ptr.webkit_web_context_get_cookie_manager(context);
        webkit.void.webkit_cookie_manager_set_persistent_storage(cookies, `${profile.directory}/cookies.sqlite`, 1);
        return context;
      } finally { gobject.void.g_object_unref(manager); }
    }, context => gobject.void.g_object_unref(context)) : null;
    let sessionOwnsProfile = false;
    try {
    const web = lease ? webkit.ptr.webkit_web_view_new_with_context(lease.value) : webkit.ptr.webkit_web_view_new();
    const window = gtk.ptr.gtk_window_new(0);
    if (app.cornerRadius > 0) {
      const gdk = Native.library('libgdk-3.so.0');
      const visual = gdk.ptr.gdk_screen_get_rgba_visual(gtk.ptr.gtk_widget_get_screen(window));
      app.check(!Native.isNull(visual), 'The desktop does not support transparent windows.');
      gtk.void.gtk_widget_set_visual(window, visual);
      gtk.void.gtk_widget_set_app_paintable(window, 1);
      // GdkRGBA is four doubles. Let the page's rounded panel paint the window;
      // neither GTK nor WebKit should fill its transparent outer corners.
      webkit.void.webkit_web_view_set_background_color(web, new Float64Array(4).buffer);
    }
    app.setWindowBackend(gobject.str.g_type_name_from_instance(gtk.ptr.gtk_widget_get_display(window)));
    if (app.windowCapabilities.restorePosition && (!app.sessionMode || app.cascade)) {
      const gdk = Native.library('libgdk-3.so.0');
      const display = gtk.ptr.gtk_widget_get_display(window);
      const monitor = gdk.ptr.gdk_display_get_monitor_at_point(display, app.state.x ?? 120, app.state.y ?? 120);
      const area = new Int32Array(4);
      gdk.void.gdk_monitor_get_workarea(monitor, area.buffer);
      [app.state.x, app.state.y, app.state.width, app.state.height] = app.placeWindow(
        [app.state.x ?? area[0] + 80, app.state.y ?? area[1] + 80, app.state.width, app.state.height], Array.from(area));
    }
    app.window = window;
    app.raise = () => { app.lifecycle?.visible(); presentGtkWindow(window); };
    app.quit = () => app.sessionMode ? app.dispose?.() : gtk.void.gtk_main_quit();
    const callbacks = [];
    function connect(object, signal, result, examples, handler) {
      const callback = Native.callback.returns(result)(...examples, app.guarded(handler, result === 'void' ? undefined : 0));
      callbacks.push(callback);
      gobject.u64.g_signal_connect_data(object, signal, callback, null, undefined, 0);
    }
    this.installWebPermissions?.(app, web, webkit, gobject, connect);
    const embeddedPopup = app.dockHost && !app.decorated;
    function loadPage() {
      if (app.documentHTML === null) webkit.void.webkit_web_view_load_uri(web, app.homeURL);
      else webkit.void.webkit_web_view_load_html(web,
        embeddedPopup ? titlebarDocument(app.documentHTML, true, app.separateQuitAction, true) : app.documentHTML, app.homeURL);
    }
    const diagnostics = new GtkWebViewDiagnostics(app, web, connect, loadPage);
    app.evaluate = script => webkit.void.webkit_web_view_evaluate_javascript(web, script, -1n, null, null, null, undefined, null);
    app.setTopmost = value => {
      app.check(!value || app.windowCapabilities.alwaysOnTop, app.windowCapabilities.limitation);
      gtk.void.gtk_window_set_keep_above(window, Number(value));
    };
    gtk.void.gtk_window_set_title(window, app.title);
    // Let GTK own the title-bar gesture, including activation and dragging
    // in one press. This avoids the separate XWayland frame's focus handoff.
    const titlebar = app.styledWindow ? null : gtk.ptr.gtk_header_bar_new();
    if (app.styledWindow) {
      gtk.void.gtk_window_set_decorated(window, 0);
      gtk.void.gtk_window_set_resizable(window, 1);
      if (!this.installStyledChrome) app.styledWindow.native = new GtkStyledWindow(app, window, web);
    } else {
      gtk.void.gtk_header_bar_set_title(titlebar, app.title);
      gtk.void.gtk_header_bar_set_show_close_button(titlebar, 1);
      gtk.void.gtk_window_set_titlebar(window, titlebar);
      // Start the compositor gesture on the original press, including when
      // this window is inactive. Leave buttons and double-clicks to GTK.
      const gdk = Native.library('libgdk-3.so.0');
      connect(titlebar, 'button-press-event', 'i32', [null, null, null], (_bar, event) => {
        if (gdk.gdk_event_get_event_type(event) !== 4) return 0;
        const target = gtk.ptr.gtk_get_event_widget(event);
        const buttonAncestor = gtk.ptr.gtk_widget_get_ancestor(target, gtk.u64.gtk_button_get_type());
        if (!Native.isNull(buttonAncestor)) return 0;
        const button = new Uint32Array(1), x = new Float64Array(1), y = new Float64Array(1);
        if (!gdk.gdk_event_get_button(event, button.buffer) || button[0] !== 1 ||
            !gdk.gdk_event_get_root_coords(event, x.buffer, y.buffer)) return 0;
        gtk.void.gtk_window_begin_move_drag(window, 1, Math.round(x[0]), Math.round(y[0]),
          gdk.u32.gdk_event_get_time(event));
        return 1;
      });
    }
    // Embedded native guest windows are stacked above the host WebView. Its
    // toolbar therefore needs a native popup to draw over the selected guest.
    const titlebarMenu = (app.decorated || embeddedPopup) && app.documentHTML !== null
      ? new GtkTitlebarMenu(app, Native.search(['libgtk-3.so.0', 'libgobject-2.0.so.0', 'libgdk-3.so.0']), window, titlebar, app.evaluate) : null;
    if (titlebarMenu) app.showDockMenu = rect => titlebarMenu.openAt(web, rect);
    if (app.dashboard) {
      gtk.void.gtk_window_set_decorated(window, 0);
      gtk.void.gtk_window_set_resizable(window, 0);
    }
    gtk.void.gtk_window_set_default_size(window, app.state.width, app.state.height);
    gtk.void.gtk_widget_set_size_request(window, ...(app.minimumWindowSize || [600, 360]));
    if (app.windowCapabilities.restorePosition && app.state.x !== null && app.state.y !== null)
      gtk.void.gtk_window_move(window, app.state.x, app.state.y);
    app.state.top = app.state.top && app.windowCapabilities.alwaysOnTop;
    app.setTopmost(app.state.top);
    setWindowIcon(window, app);
    const content = this.installWebContent ? this.installWebContent(app, window, web, gtk, webkit, connect, titlebar) : web;
    // The host grips must sit above every native guest socket. WebView hit
    // regions cannot receive presses through another process's embedded window.
    const mainContent = app.dockHost ? installGtkDockHost(app, content, connect) : content;
    const outerResize = app.styledWindow && (app.dockHost || app.nativeResizeEdges)
      ? gtkOuterResize(app, window, mainContent, connect) : null;
    gtk.void.gtk_container_add(window, outerResize ? outerResize.widget : mainContent);
    const closeWindowParent = installGtkWindowParent(app, window);
    const saveFrame = this.manageWindowFrame(app, window, connect);
    app.resizeWindow = (width, height) => {
      if (app.dashboard) gtk.void.gtk_widget_set_size_request(window, width, height);
      gtk.void.gtk_window_resize(window, width, height);
    };
    app.beginDrag = (x, y) => gtk.void.gtk_window_begin_move_drag(window, 1,
      Math.round(x), Math.round(y), gtk.u32.gtk_get_current_event_time());
    connect(window, 'delete-event', 'i32', [null, null, null], () => {
      diagnostics.reports.event('window.close'); saveFrame();
      if (app.onCloseRequested?.() !== false) app.quit();
      return 1;
    });
    const manager = webkit.ptr.webkit_web_view_get_user_content_manager(web);
    connect(manager, 'script-message-received::windowAction', 'void', [null, null, null], (_manager, result) => {
      const value = webkit.ptr.webkit_javascript_result_get_js_value(result);
      const text = jsc.ptr.jsc_value_to_string(value);
      try {
        const buffer = new ArrayBuffer(Number(app.libc.u64.strlen(text)) + 1);
        app.libc.ptr.memcpy(buffer, text, BigInt(buffer.byteLength));
        const message = readString(buffer);
        if (!(receiveClipboardImage(app, message) || app.receiveAppHeaderDrag?.(message) || app.receiveThemeMessage(message)) && !diagnostics.receive(message) && !app.styledWindow?.receive(message) && !titlebarMenu?.receive(message)) app.handleMessage(message);
        pumpJobs();
      } finally { glib.void.g_free(text); }
    });
    app.check(webkit.webkit_user_content_manager_register_script_message_handler(manager, 'windowAction'), 'Cannot register window messages');
    connect(web, 'decide-policy', 'i32', [null, null, 0, null], (_web, decision, type) => {
      if (app.documentHTML === null || (type !== 0 && type !== 1)) return 0;
      const action = webkit.ptr.webkit_navigation_policy_decision_get_navigation_action(decision);
      const request = webkit.ptr.webkit_navigation_action_get_request(action);
      const uri = webkit.str.webkit_uri_request_get_uri(request);
      if (uri === app.homeURL || uri?.startsWith(app.homeURL + '#') || uri === 'about:blank' || uri === 'about:srcdoc') return 0;
      webkit.void.webkit_policy_decision_ignore(decision); return 1;
    });
    // Present the native window while WebKit loads the document. Dock guests
    // still wait for their host decision before mapping a standalone window.
    app.dockGuest = installGtkDock(app, window, content, connect, {standaloneParent: outerResize?.widget || window});
    if (app.dockGuest) {
      connect(web, 'load-changed', 'void', [null, 0, null], (_web, event) => {
        if (event === 3 && app.dockGuest.host)
          app.evaluate("window.nicotineToolbar?.setDocked(true); document.documentElement.classList.add('nicotine-docked')");
      });
      app.dockGuest.open();
    }
    else if (app.visibleOnOpen !== false) gtk.void.gtk_widget_show_all(window);
    loadPage();
    const timer = Native.callback.i32(null, app.guarded(() => { saveFrame(); app.pollReload(); diagnostics.tick(); return 1; }, 0));
    const timerId = glib.g_timeout_add(500, timer, null);
    const position = new HyprlandPosition(app);
    let disposed = false;
    app.dispose = () => {
      if (disposed) return;
      disposed = true;
      try {
      app.dockGuest?.close();
      app.closeDockWatch?.();
      app.onDockShutdown?.();
      closeWindowParent();
      position.close();
      diagnostics.close();
      saveFrame();
      app.closeWindowGeometry();
      glib.g_source_remove(timerId);
      gtk.void.gtk_widget_destroy(window);
      outerResize?.close();
      app.window = null;
      } finally {
        if (sessionOwnsProfile) { sessionOwnsProfile = false; lease?.release(); }
        app.onClosed?.();
      }
    };
    if (app.sessionMode) {
      sessionOwnsProfile = true;
      app.nativeCallbacks = [callbacks, timer];
      return;
    }
    try { gtk.void.gtk_main(); }
    finally { app.dispose(); }
    if (app.callbackFailure) throw app.callbackFailure;
    } finally { if (!sessionOwnsProfile) lease?.release(); }
  }
}

function readString(buffer) {
  const bytes = new Uint8Array(buffer);
  return decodeStrictUTF8(bytes.subarray(0, bytes.length - 1));
}
