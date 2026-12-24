import { menuLabels } from '../menu-model.js';
import { wideText } from '../text.js';
import { recoverWindowsWindow } from '../window-visibility-windows.js';
import { installUpdateMenu } from '../updates/menu-windows.js';
import { drawRemoteMenuButton } from '../updates/menu-button-windows.js';
import { createWebViewEnvironment } from './loader.js';
import { navigateDocument } from './document.js';
import { WindowsTitlebarMenu } from '../titlebar-menu/windows.js';
import { WindowsCaptionMenu } from '../caption-menu-windows.js';
import { setWindowIcon } from '../icon-windows.js';
import { Win32Adapter } from '../adapter-windows.js';
import { comDispatch, comGuid, E_NOINTERFACE, IUNKNOWN } from '../com-windows.js';
import { menuCheckboxes } from '../menu-windows.js';
import {installWindowsDock, installWindowsDockHost, WINDOWS_DOCK_EJECT} from '../dock/windows.js';

let nextWindow = 0;

export class Win32WebViewAdapter extends Win32Adapter {
  toggleMaximize(app) {
    const user = Native.library('user32.dll');
    user.ShowWindow(app.window, user.IsZoomed(app.window) ? 9 : 3);
  }
  sessionViews = [];
  beginSession() {}
  runSession() {
    const user = Native.library('user32.dll');
    const message = new ArrayBuffer(48);
    let result;
    while ((result = user.GetMessageW(message, null, 0, 0)) > 0) {
      if (this.sessionViews.some(view => view.filterChildMessage?.(message))) continue;
      user.TranslateMessage(message);
      user.i64.DispatchMessageW(message);
    }
    if (result === -1) throw new Error('Windows message loop failed');
  }
  exitSession() { Native.library('user32.dll').void.PostQuitMessage(0); }
  endSession() {
    for (const view of this.sessionViews) view.dispose();
    this.sessionViews = [];
  }
  runWebView(app) {
    while (this.runWebViewOnce(app)) {}
  }
  runWebViewOnce(app) {
    const user = Native.library('user32.dll');
    const ole = Native.library('ole32.dll');
    const automation = Native.library('oleaut32.dll');
    const retained = [];
    function success(result, operation) { app.check(result >= 0, `${operation} failed (HRESULT 0x${(result >>> 0).toString(16)}).`); }
    function call(instance, slot, ...arguments_) {
      const invoked = comDispatch(automation, instance, slot, ...arguments_);
      success(invoked.call, 'COM dispatch');
      success(invoked.result, `WebView2 method ${slot}`);
      return invoked.result;
    }
    function callback(iid, parameters, invoke) {
      const identity = comGuid(iid), unknown = comGuid(IUNKNOWN);
      let references = 1;
      const instance = new BigUint64Array(1);
      const methods = [
        Native.callback.i32(null, null, null, (_self, requested, output) => {
          const matched = app.libc.memcmp(requested, identity, 16n) === 0 || app.libc.memcmp(requested, unknown, 16n) === 0;
          const address = new BigUint64Array([matched ? Native.address(instance.buffer) : 0n]).buffer;
          app.libc.ptr.memcpy(output, address, 8n);
          if (matched) references++;
          return matched ? 0 : E_NOINTERFACE;
        }),
        Native.callback.u32(null, () => ++references),
        Native.callback.u32(null, () => --references),
        Native.callback.i32(null, ...parameters, (_self, ...args) => {
          try { invoke(...args); return 0; } catch (error) { fail(error); return -2147467259; }
        })
      ];
      const vtable = new BigUint64Array(methods.map(method => Native.address(method)));
      instance[0] = Native.address(vtable.buffer);
      retained.push(instance, vtable, methods, identity, unknown);
      return instance.buffer;
    }
    const instance = app.kernel.ptr.GetModuleHandleW(null);
    const className = app.wide('NicotineWebViewWindow' + ++nextWindow);
    let window = null, browser = null, controller = null, browserEnvironment = null, menuButton = null;
    // Optional header strip: a second, local WebView2 above the main one for
    // apps whose remote page cannot host the shared header bar.
    const strip = app.headerStrip?.() || null;
    let header = null, headerController = null, headerClosed = false;
    let ready = false, closed = false, failure = null, controlsVisible = null, forceClose = false;
    let controllerClosed = false;
    let initiallyPresented = false;
    let dockShutdown = false;
    let recoveringDockWindow = false;
    let titlebarMenu = null, pickerMenu = null, pickerCaption = null;
    let roundedFrame = '';
    function closeController() {
      if (headerController && !headerClosed) { headerClosed = true; call(headerController, 24); }
      if (!controller || controllerClosed) return;
      controllerClosed = true;
      call(controller, 24); // Close once, while the COM reference is still owned.
    }
    function closeDock() {
      if (dockShutdown) return true;
      app.onDockShutdown?.();
      if (app.dockNative?.close() === false) return false;
      dockShutdown = true;
      return true;
    }
    function fail(error) {
      failure = error;
      app.dockGuest?.close();
      if (!closeDock()) return;
      // Window.start shows the shared Error dialog after the message loop exits.
      if (window && !closed) user.DestroyWindow(window);
    }
    function frame() {
      if (!ready || app.dockGuest?.host || app.state.fullscreen || user.IsIconic(window) || user.IsZoomed(window)) return;
      const bounds = new Int32Array(4);
      if (user.GetWindowRect(window, bounds.buffer)) {
        const [x, y, right, bottom] = bounds;
        Object.assign(app.state, {x, y, width: right - x, height: bottom - y});
        app.recordWindowGeometry([app.state.x, app.state.y, app.state.width, app.state.height]);
        app.save();
      }
    }
    app.saveBeforeReload = frame;
    function setFullScreen(value) {
      if (value) frame();
      app.state.fullscreen = value; app.save();
      if (value) {
        const monitor = user.ptr.MonitorFromWindow(window, 2);
        const info = new Int32Array(10); info[0] = 40;
        app.check(user.GetMonitorInfoW(monitor, info.buffer), 'Cannot determine fullscreen monitor');
        user.i64.SetWindowLongPtrW(window, -16, 0x80000000n);
        user.SetWindowPos(window, 0n, info[1], info[2], info[3] - info[1], info[4] - info[2], 0x24);
      } else {
        user.i64.SetWindowLongPtrW(window, -16, app.decorated ? 0x00cf0000n : 0x800f0000n);
        user.SetWindowPos(window, 0n, app.state.x, app.state.y, app.state.width, app.state.height, 0x24);
      }
      fitBrowser();
    }
    function fitBrowser() {
      if (!controller || controllerClosed) return;
      const bounds = new Int32Array(4);
      user.GetClientRect(window, bounds.buffer);
      if (strip) {
        const height = Math.round(strip.height * user.GetDpiForWindow(window) / 96);
        if (headerController && !headerClosed) call(headerController, 6, new Int32Array([0, 0, bounds[2], Math.min(height, bounds[3])]).buffer);
        bounds[1] = Math.min(height, bounds[3]);
      }
      // A 16-byte RECT passed by value is passed indirectly by the Win64 ABI.
      call(controller, 6, bounds.buffer); // put_Bounds
      if (menuButton) user.SetWindowPos(menuButton, 0n, bounds[2] - 44, 44, 36, 36, 0x10);
    }
    function presentInitialWindow() {
      // The shared guest protocol owns startup rendezvous and clears this flag
      // after attach or a definitive standalone decision. Never map a pending
      // guest as a standalone top-level window.
      if (!ready || initiallyPresented || app.dockGuest?.startupPending) return;
      initiallyPresented = true;
      if (app.visibleOnOpen === false || app.dockGuest?.host || app.lifecycle?.hidden) return;
      user.ShowWindow(window, app.activateOnOpen === false ? 4 : 5);
      app.setTopmost(app.state.top);
      if (app.state.fullscreen && !app.engineTest) setFullScreen(true);
    }
    function roundWindow() {
      // Titled windows retain the DWM frame. A custom region opts them out
      // of the system's normal frame/corner rendering.
      if (!window || app.dockGuest?.host || app.decorated || !app.cornerRadius) return;
      const gdi = Native.library('gdi32.dll'), bounds = new Int32Array(4);
      app.check(user.GetWindowRect(window, bounds.buffer), 'Cannot read window bounds');
      const diameter = Math.round(2 * app.cornerRadius * user.GetDpiForWindow(window) / 96);
      const frame = [bounds[2] - bounds[0], bounds[3] - bounds[1], diameter].join(':');
      if (roundedFrame === frame) return;
      roundedFrame = frame; // SetWindowRgn can synchronously send window messages.
      const region = gdi.ptr.CreateRoundRectRgn(0, 0, bounds[2] - bounds[0] + 1,
        bounds[3] - bounds[1] + 1, diameter, diameter);
      app.check(!Native.isNull(region), 'Cannot create rounded window');
      // Windows owns the region after a successful SetWindowRgn.
      if (!user.SetWindowRgn(window, region, true)) {
        gdi.DeleteObject(region);
        throw Error('Cannot apply rounded window');
      }
    }
    const popup = user.ptr.CreatePopupMenu();
    const labels = [app.focusLabel, app.chooseLabel, 'Reload', menuLabels.topmost, menuLabels.startup, app.decorated ? null : app.sessionMode ? 'Close window' : 'Quit'];
    labels.forEach((label, index) => { if (label) user.AppendMenuW(popup, 0, BigInt(index + 1), app.wide(label)); });
    user.AppendMenuW(popup, 0, 9n, app.wide(menuLabels.about));
    const checks = menuCheckboxes();
    for (const id of [1, 4, 5]) if (labels[id - 1]) checks.attach(popup, id);
    const updateMenu = installUpdateMenu(app, user, popup, 5, checks,
      () => user.PostMessageW(window, 0x111, 7n, 0n));
    let pickerUpdates;
    app.refreshUpdateMenu = () => {
      updateMenu.refresh(); pickerUpdates?.refresh();
      pickerCaption?.attention(app.updateMenuItems.some(item => item.attention));
      if (menuButton) {
        const item = app.updateMenuItems.find(entry => entry.attention);
        user.SetWindowTextW(menuButton, app.wide(item ? 'Application menu — ' + item.label : 'Application menu'));
        user.InvalidateRect(menuButton, null, false);
      }
    };
    function syncMenus() {
      for (const [id, active] of [[1, app.state.compact], [4, app.state.top], [5, app.login.enabled()]]) {
        user.CheckMenuItem(popup, id, active ? 8 : 0);
        if (pickerMenu && (id === 4 || id === 5)) user.CheckMenuItem(pickerMenu, 0x2000 + id * 16, active ? 8 : 0);
      }
    }
    function applyFocus() {
      if (browser) call(browser, 29, app.wide(app.pageScript()), null); // ExecuteScript
      app.save(); syncMenus();
    }
    const procedure = Native.callback.i64(null, Native.u32(0), Native.u64(0n), 0n, (handle, message, word, parameter) => {
      try {
        if (message === WINDOWS_DOCK_EJECT) {
          if (word === 1n) app.dockGuest?.closeWindow();
          else if (word === 2n) app.dockGuest?.detach(true, true);
          else app.dockGuest?.detach();
          return 1n;
        }
        if (message === 0x113) { app.pollReload(); presentInitialWindow(); app.sessionTick?.(); }
        if (message === 0x113 && menuButton) { // WM_TIMER: hover includes the native button and webview children.
          const point = new Int32Array(2), bounds = new Int32Array(4);
          user.GetCursorPos(point.buffer); user.GetWindowRect(handle, bounds.buffer);
          const inside = point[0] >= bounds[0] && point[0] < bounds[2] && point[1] >= bounds[1] && point[1] < bounds[3];
          if (browser && inside !== controlsVisible) {
            controlsVisible = inside;
            call(browser, 29, app.wide(`if(window.nicotineViewHover) window.nicotineViewHover(${inside});`), null);
          }
          return 0n;
        }
        if (message === 0x002b && menuButton) { // WM_DRAWITEM: remote-page menu button.
          const record = new ArrayBuffer(64);
          app.libc.ptr.memcpy(record, Native.pointer(parameter), 64n);
          const fields = new DataView(record);
          if (fields.getUint32(4, true) === 7) {
            const dc = Native.pointer(fields.getBigUint64(32, true));
            const rect = record.slice(40, 56);
            const gdi = Native.library('gdi32.dll');
            drawRemoteMenuButton(app, user, gdi, handle, dc, rect, fields.getUint32(16, true));
            return 1n;
          }
        }
        if (message === 2) {
          closed = true;
          closeController();
          if (app.sessionMode) app.onClosed();
          else user.void.PostQuitMessage(0);
          app.window = null;
          return 0n;
        }
        if (message === 0x10) {
          frame();
          if (!forceClose && app.onCloseRequested?.() === false) return 0n;
          if (!closeDock()) return 0n;
          app.dockGuest?.close();
          user.DestroyWindow(handle); return 0n;
        }
        if (message === 0x24 && app.styledWindow) { // WM_GETMINMAXINFO
          const limits = new Int32Array(10);
          app.libc.ptr.memcpy(limits.buffer, Native.pointer(parameter), 40n);
          [limits[6], limits[7]] = app.minimumWindowSize || [320, 240];
          app.libc.ptr.memcpy(Native.pointer(parameter), limits.buffer, 40n);
          return 0n;
        }
        if (message === 0x214 && app.state.compact) { // WM_SIZING: proposed outer rectangle.
          const proposed = new Int32Array(4), current = new Int32Array(4), client = new Int32Array(4);
          app.libc.ptr.memcpy(proposed.buffer, Native.pointer(parameter), 16n);
          user.GetWindowRect(handle, current.buffer); user.GetClientRect(handle, client.buffer);
          const oldWidth = current[2] - current[0], oldHeight = current[3] - current[1];
          const [width, height] = app.fitVideoFrame(proposed[2] - proposed[0], proposed[3] - proposed[1],
            oldWidth, oldHeight, oldWidth - client[2], oldHeight - client[3], app.aspectRatio);
          const edge = Number(word);
          if ([1, 4, 7].includes(edge)) proposed[0] = proposed[2] - width;
          else proposed[2] = proposed[0] + width;
          if ([3, 4, 5].includes(edge)) proposed[1] = proposed[3] - height;
          else proposed[3] = proposed[1] + height;
          app.libc.ptr.memcpy(Native.pointer(parameter), proposed.buffer, 16n);
          return 1n;
        }
        if (message === 5) { roundWindow(); fitBrowser(); frame(); return 0n; }
        if (message === 0x47) { roundWindow(); frame(); if (controller && !controllerClosed) call(controller, 23); }
        if (message === 0x111) {
          const action = Number(word & 0xffffn);
          if (updateMenu.dispatch(action)) return 0n;
          if (action === 7) {
            const bounds = new Int32Array(4); user.GetWindowRect(menuButton, bounds.buffer);
            const selected = user.TrackPopupMenu(popup, 0x108, bounds[2], bounds[3], 0, handle, null);
            if (selected) user.i64.SendMessageW(handle, 0x111, BigInt(selected), 0n);
          }
          if (action === 1) { app.state.compact = true; applyFocus(); }
          if (action === 2) {
            if (app.openAnotherCamera) app.openAnotherCamera();
            else { app.state.compact = false; applyFocus(); if (browser) call(browser, 5, app.wide(app.homeURL)); }
          }
          if (action === 3 && browser) call(browser, 31); // Reload
          if (action === 4) { app.state.top = !app.state.top; user.SetWindowPos(handle, app.state.top ? -1n : -2n, 0, 0, 0, 0, 3); app.save(); syncMenus(); }
          if (action === 5) { app.login.set(!app.login.enabled()); syncMenus(); }
          if (action === 6) { frame(); if (app.onCloseRequested?.() !== false) app.quit(); }
          if (action === 8) app.quitSession();
          if (action === 9) {
            if (app.documentHTML !== null) app.evaluate("document.getElementById('nicotine-about')?.showModal();");
            else {
              const privacy = app.privacyPolicyURL;
              const text = app.aboutText + (privacy ? '\n\nOpen the Privacy Policy in your browser?' : '');
              if (user.MessageBoxW(handle, app.wide(text), app.wide('About ' + app.title), privacy ? 0x124 : 0x40) === 6)
                app.openPrivacyPolicy();
            }
          }
          return 0n;
        }
        return user.i64.DefWindowProcW(handle, Native.u32(message), word, parameter);
      } catch (error) { fail(error); return 0n; }
    });
    const windowClass = new ArrayBuffer(72), fields = new DataView(windowClass);
    fields.setBigUint64(8, Native.address(procedure), true);
    fields.setBigUint64(24, Native.address(instance), true);
    fields.setBigUint64(40, Native.address(user.ptr.LoadCursorW(null, 32512n)), true);
    fields.setBigUint64(48, 6n, true);
    fields.setBigUint64(64, Native.address(className), true);
    app.check(user.RegisterClassW(windowClass), 'Cannot register webview window');
    if (!app.sessionMode || app.cascade) {
      const rectangle = new Int32Array([app.state.x ?? 80, app.state.y ?? 80,
        (app.state.x ?? 80) + app.state.width, (app.state.y ?? 80) + app.state.height]);
      const monitor = user.ptr.MonitorFromRect(rectangle.buffer, 2);
      const info = new Int32Array(10); info[0] = 40;
      app.check(user.GetMonitorInfoW(monitor, info.buffer), 'Cannot read desktop work area');
      [app.state.x, app.state.y, app.state.width, app.state.height] = app.placeWindow(
        [rectangle[0], rectangle[1], app.state.width, app.state.height],
        [info[5], info[6], info[7] - info[5], info[8] - info[6]]);
    }
    const windowStyle = Native.u32(app.decorated ? 0x00cf0000 : app.dashboard ? 0x80000000 : 0x800f0000);
    window = user.ptr.CreateWindowExW(0, className, app.wide(app.windowTitle ?? app.title), windowStyle,
      app.state.x ?? -2147483648, app.state.y ?? -2147483648, app.state.width, app.state.height, null, 0n, instance, null);
    app.check(!Native.isNull(window), 'Cannot create webview window');
    app.window = window;
    app.withWindowParent = launch => launch('win32:' + Native.address(window));
    app.setWindowParent = handle => {
      const parent = handle?.startsWith('win32:') ? BigInt(handle.slice(6)) : 0n;
      if (!parent || user.IsWindow(parent)) user.i64.SetWindowLongPtrW(window, -8, parent);
    };
    if (app.windowParent) app.setWindowParent(app.windowParent);
    setWindowIcon(window, app);
    this.configureNativeWindow?.(app, window);
    if (app.styledWindow && app.cornerRadius === 0) {
      // Preserve the app-drawn square outline instead of Windows 11 rounding.
      Native.library('dwmapi.dll').DwmSetWindowAttribute(window, 33, new Int32Array([1]).buffer, 4);
    }
    if (app.decorated && app.documentHTML?.includes('data-native-menu')) titlebarMenu = new WindowsTitlebarMenu(window, script => {
      if (browser) call(browser, 29, app.wide(script), null);
    });
    if (app.decorated && app.sessionMode && !titlebarMenu) {
      pickerMenu = user.ptr.CreatePopupMenu();
      pickerCaption = new WindowsCaptionMenu(window, pickerMenu, command => {
        if (pickerUpdates?.dispatch(command)) return;
        const action = (command - 0x2000) / 16;
        if ([4, 5, 9].includes(action)) {
          user.i64.SendMessageW(window, 0x111, BigInt(action), 0n);
          if (action === 4 || action === 5) pickerCaption.reopen();
        }
      });
      [[4, menuLabels.topmost], [5, menuLabels.startup], [9, menuLabels.about]].forEach(([action, title], position) => {
        const id = 0x2000 + action * 16;
        user.InsertMenuW(pickerMenu, position, 0x400, BigInt(id), app.wide(title));
        if (action === 4 || action === 5) checks.attach(pickerMenu, id);
      });
      pickerUpdates = installUpdateMenu(app, user, pickerMenu, 2, checks,
        () => pickerCaption.reopen());
    }
    roundWindow();
    app.quit = () => { forceClose = true; user.PostMessageW(window, 0x10, 0n, 0n); };
    app.hide ??= () => { frame(); user.ShowWindow(window, 0); };
    app.minimize ??= () => { frame(); user.ShowWindow(window, 6); };
    app.isMinimized ??= () => Boolean(user.IsIconic(window));
    app.resizeWindow = (width, height) => user.SetWindowPos(window, 0n, 0, 0, width, height, 0x16);
    app.beginDrag = () => { user.ReleaseCapture(); user.PostMessageW(window, 0xa1, 2n, 0n); };
    app.beginResize = (edge = 'se') => {
      const direction = {w: 1, e: 2, n: 3, nw: 4, ne: 5, s: 6, sw: 7, se: 8}[edge];
      user.ReleaseCapture();
      user.PostMessageW(window, 0x112, 0xf000n + BigInt(direction), 0n); // SC_SIZE
    };
    app.showWithoutActivation = () => {
      user.ShowWindow(window, user.IsIconic(window) ? 4 : 8);
      user.SetWindowPos(window, 0n, 0, 0, 0, 0, 0x13); // No move, resize or activation.
    };
    app.raise = () => { app.lifecycle?.visible(); user.ShowWindow(window, user.IsIconic(window) ? 9 : 5); recoverWindowsWindow(window, user); user.SetForegroundWindow(window); };
    app.setTitle = title => user.SetWindowTextW(window, app.wide(title));
    app.setTopmost = value => user.SetWindowPos(window, value ? -1n : -2n, 0, 0, 0, 0, 3);
    app.showDockMenu = rect => titlebarMenu?.show(rect);
    installWindowsDockHost(app, window);
    app.dockGuest = installWindowsDock(app, window, {
      save:frame, fit:fitBrowser, show:presentInitialWindow,
      chrome:docked => {
        app.evaluate?.(`window.nicotineToolbar?.setDocked(${docked});
          document.documentElement.classList.toggle('nicotine-docked',${docked});`);
        if (docked) user.SetWindowRgn(window, null, true);
        else { roundedFrame = ''; roundWindow(); }
      }
    });
    if (app.documentHTML === null && !app.decorated && !strip) menuButton = user.ptr.CreateWindowExW(0, app.wide('BUTTON'), app.wide('Application menu'), 0x5001000b,
      app.state.width - 44, 44, 36, 36, window, 7n, instance, null);
    if (app.documentHTML === null && !app.decorated && !strip) app.check(!Native.isNull(menuButton), 'Cannot create webview menu');
    user.u64.SetTimer(window, 1n, 150, null);
    user.SetWindowPos(window, app.state.top ? -1n : -2n, 0, 0, 0, 0, app.activateOnOpen === false ? 0x13 : 3);
    syncMenus();
    success(ole.CoInitializeEx(null, 2), 'Initialize COM apartment');
    let disposed = false;
    app.dispose = () => {
      if (disposed) return;
      if (!closeDock()) return;
      disposed = true;
      app.dockGuest?.close();
      if (!recoveringDockWindow) app.closeWindowGeometry();
      closeController();
      // DestroyWindow calls the window procedure synchronously. Keep its COM
      // references alive until WM_DESTROY and onClosed have finished.
      if (!closed) user.DestroyWindow(window);
      app.window = null;
      if (header) call(header, 2);
      if (headerController) call(headerController, 2);
      if (browser) call(browser, 2);
      if (controller) call(controller, 2);
      if (browserEnvironment) call(browserEnvironment, 2);
      user.DestroyMenu(popup);
      checks.dispose();
      titlebarMenu?.close();
      pickerCaption?.close();
      if (pickerMenu) user.DestroyMenu(pickerMenu);
      user.UnregisterClassW(className, instance);
      ole.void.CoUninitialize();
      const sessionIndex = this.sessionViews.indexOf(app);
      if (sessionIndex >= 0) this.sessionViews.splice(sessionIndex,1);
    };
    try {
      const controllerReady = callback('6c4819f3-c9b7-4260-8127-c9f5bde7f68c', [0, null], (result, created) => {
        success(result, 'Create WebView2 controller');
        controller = created; call(controller, 1);
        if (closed) { closeController(); return; }
        const output = new BigUint64Array(1);
        call(controller, 25, output.buffer);
        browser = Native.pointer(output[0]);
        app.evaluate = script => call(browser, 29, app.wide(script), null);
        fitBrowser(); call(controller, 4, 1);
        const navigated = callback('d33a35bf-1c49-4f98-93ab-006e0533fe1c', [null, null], () => {
          if (app.dockGuest?.host) app.evaluate(`window.nicotineToolbar?.setDocked(true);
            document.documentElement.classList.add('nicotine-docked');`);
          if (!app.engineTest) applyFocus();
          else call(browser, 29, app.wide(`window.chrome.webview.postMessage(${app.engineProbe});`), null);
        });
        call(browser, 15, navigated, new ArrayBuffer(8));
        const newWindow = callback('d4c185fe-c81c-4989-97af-2d3fa7ab5651', [null, null], (_sender, args) => {
          const output = new BigUint64Array(1);
          call(args, 3, output.buffer);
          const uri = Native.pointer(output[0]);
          try { call(args, 6, 1); if (app.documentHTML === null) call(browser, 5, uri); } finally { ole.void.CoTaskMemFree(uri); }
        });
        call(browser, 44, newWindow, new ArrayBuffer(8));
        // Optional app-adapter browser events, such as navigation policy.
        this.installBrowser?.(app, {browser, controller, call, callback, ole});
        const message = () => callback('57213f19-00e6-49fa-8e07-898ea01ecbd2', [null, null], (_sender, args) => {
          const output = new BigUint64Array(1);
          call(args, 5, output.buffer);
          const pointer = Native.pointer(output[0]);
          const length = Number(app.libc.u64.wcslen(pointer));
          const chars = new ArrayBuffer(length * 2);
          app.libc.ptr.memcpy(chars, pointer, BigInt(chars.byteLength));
          ole.void.CoTaskMemFree(pointer);
          const text = wideText(chars);
          if (!app.engineTest) {
            if (strip?.receive?.(text)) return;
            if ((app.receiveAppHeaderDrag?.(text) || app.receiveThemeMessage(text)) || app.styledWindow?.receive(text) || titlebarMenu?.receive(text)) return;
            if (app.sessionMessage) app.sessionMessage(text);
            if (app.handleMessage && app.documentHTML !== null) { app.handleMessage(text); return; }
            if (text === 'drag' && !app.state.fullscreen) { user.ReleaseCapture(); user.PostMessageW(window, 0xa1, 2n, 0n); }
            if (text === 'fullscreen') setFullScreen(!app.state.fullscreen);
            if (text === 'exit-fullscreen' && app.state.fullscreen) setFullScreen(false);
            return;
          }
          console.log('Nicotine engine capabilities:', text);
          const capabilities = JSON.parse(text);
          if (capabilities.webrtc !== 'function' || !capabilities.h264) failure = Error('WebRTC/H.264 unavailable');
          user.DestroyWindow(window);
        });
        call(browser, 34, message(), new ArrayBuffer(8));
        if (strip) {
          const headerReady = callback('6c4819f3-c9b7-4260-8127-c9f5bde7f68c', [0, null], (result, created) => {
            success(result, 'Create header strip');
            headerController = created; call(headerController, 1);
            if (closed) { headerClosed = true; call(headerController, 24); return; }
            const view = new BigUint64Array(1);
            call(headerController, 25, view.buffer);
            header = Native.pointer(view[0]);
            app.evaluateHeaderStrip = script => { if (header && !headerClosed) call(header, 29, app.wide(script), null); };
            call(headerController, 4, 1);
            fitBrowser();
            call(header, 34, message(), new ArrayBuffer(8));
            navigateDocument({browser:header, environment:browserEnvironment, html:strip.html,
              name:`header-${nextWindow}`, call, callback, wide:app.wide, libc:app.libc, ole});
          });
          call(browserEnvironment, 3, window, headerReady);
        }
        const scriptReady = callback('b99369f3-9b11-47b5-bc6f-8e7895fcea17', [0, null], result => {
          success(result, 'Install page customization');
          if (app.engineTest || app.documentHTML !== null) {
            navigateDocument({browser, environment:browserEnvironment,
              html:app.engineTest ? app.engineHTML : app.documentHTML,
              name:`document-${nextWindow}`, call, callback, wide:app.wide, libc:app.libc, ole});
          } else call(browser, 5, app.wide(app.homeURL));
        });
        // Dock uses the shared windowAction channel before its ready handshake.
        const dockBridge = app.dockHost ? `window.webkit = {messageHandlers:{windowAction:{
          postMessage:text => window.chrome.webview.postMessage(text)}}};\n` : '';
        call(browser, 27, app.wide(dockBridge + app.pageScript()), scriptReady);
      });
      const environmentReady = callback('4e8a3389-c9d8-4bd2-b6b5-124fee6cc14d', [0, null], (result, created) => {
        success(result, 'Create WebView2 environment (install Microsoft Edge WebView2 Runtime if missing)');
        browserEnvironment = created; call(browserEnvironment, 1);
        if (app.browserProfile.ephemeral || app.engineTest || app.uiTest) {
          const output = new BigUint64Array(1);
          // ICoreWebView2Environment10 from the pinned, reviewable WebView2 SDK.
          // Fail on an older engine instead of silently persisting a private session.
          call(browserEnvironment, 0, comGuid('ee0eb9df-6f12-46ce-b53f-3f47b9c928e0'), output.buffer);
          const environment10 = Native.pointer(output[0]);
          let options = null;
          try {
            call(environment10, 20, output.buffer); // CreateCoreWebView2ControllerOptions
            options = Native.pointer(output[0]);
            call(options, 4, app.wide(app.browserProfile.id || 'engine-test')); // ProfileName
            call(options, 6, 1); // IsInPrivateModeEnabled
            call(environment10, 21, window, options, controllerReady);
          } finally {
            if (options) call(options, 2);
            call(environment10, 2);
          }
        } else call(browserEnvironment, 3, window, controllerReady);
      });
      ready = true;
      presentInitialWindow();
      success(createWebViewEnvironment(app, environmentReady), 'Initialize WebView2');
      if (app.sessionMode) { app.nativeCallbacks = [procedure, retained]; this.sessionViews.push(app); return; }
      const message = new ArrayBuffer(48);
      if (app.dockable) {
        // A killed foreign parent can discard the child HWND and its timer
        // without WM_DESTROY. Keep pumping independently so we can rebuild it.
        let quit = false;
        while (!quit) {
          if (!closed && app.dockGuest?.host && !user.IsWindow(window)) {
            recoveringDockWindow = true;
            break;
          }
          app.check(user.MsgWaitForMultipleObjectsEx(0, null, 150, 0x4ff, 4) !== -1,
            'Windows Dock recovery wait failed');
          while (user.PeekMessageW(message, null, 0, 0, 1)) {
            if (new DataView(message).getUint32(8, true) === 0x12) { quit = true; break; }
            if (app.filterChildMessage?.(message)) continue;
            user.TranslateMessage(message);
            user.i64.DispatchMessageW(message);
          }
        }
      } else {
        let result;
        while ((result = user.GetMessageW(message, null, 0, 0)) > 0) {
          if (app.filterChildMessage?.(message)) continue;
          user.TranslateMessage(message);
          user.i64.DispatchMessageW(message);
        }
        app.check(result !== -1, 'Windows message loop failed');
      }
    } catch (error) { fail(error); }
    finally {
      if (!app.sessionMode) app.dispose();
    }
    if (failure) throw failure;
    return recoveringDockWindow;
  }
}
