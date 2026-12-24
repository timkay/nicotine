import { recoverWindowsWindow } from './window-visibility-windows.js';
import { Storage } from './storage.js';
import { loginStartup } from './startup-windows.js';
import { installUpdateMenu } from './updates/menu-windows.js';
import { showThemeDialog } from './theme/dialog-windows.js';
import { showError } from './error-windows.js';
import { setWindowIcon } from './icon-windows.js';
import { outputPointer, memoryReader, utf8, wide, wideText } from './text.js';
import { Adapter } from './adapter.js';
import { createDrawing } from './drawing-windows.js';
import { openFileDialog } from './file-dialog-windows.js';
import { menuCheckboxes } from './menu-windows.js';

export class Win32Adapter extends Adapter {
  showError(error) { showError(error); }

  createDrawing(app) { return createDrawing(app); }

  openFileDialog(options) { return openFileDialog(options); }

  runBasic(app) {
    app.check(Native.pointerSize === 8, 'Win32 adapter requires a 64-bit runtime');
    const win = native.search(['user32.dll', 'kernel32.dll', 'gdi32.dll', 'advapi32.dll']);
    const msvcrt = Native.library('msvcrt.dll');
    if (app.adapter.configureStorage) {
      const storage = new Storage();
      app.adapter.configureStorage(app, storage, (storage.environment('APPDATA') || '.') + '\\Nicotine');
    }
    const startup = loginStartup(app);
    app.setStartup = startup.set;
    app.state.startup = startup.enabled();
    const wide = app.drawing.wide;
    const instance = win.ptr.GetModuleHandleW(null);
    const className = wide(app.preferences.windowClass);
    const settingsKey = wide(app.preferences.registry);
    const settingsName = wide('Window');
    const currentUser = 0xffffffff80000001n; // HKEY_CURRENT_USER
    const settings = Native.buffer(20); // x, y, width, height, always-on-top
    const values = new Int32Array(settings);
    const settingsSize = new Uint32Array([settings.byteLength]).buffer;
    const haveSettings =
      win.RegGetValueW(currentUser, settingsKey, settingsName, 8, null, settings, settingsSize) === 0; // RRF_RT_REG_BINARY
    let window = null,
      edit = null,
      editProcedure = null,
      originalEditProcedure = null,
      closed = false,
      pressed = null;
    let focused = false;
    const editId = 4101;
    function readWide(buffer, length) {
      return String.fromCharCode(...new Uint16Array(buffer).slice(0, length));
    }
    function updateEditPosition() {
      if (!window || !edit) return;
      const bounds = Native.buffer(16);
      win.GetClientRect(window, bounds);
      const [, , clientWidth, clientHeight] = new Int32Array(bounds);
      const diameter = Math.min(clientWidth, clientHeight), scale = diameter / 250.0;
      const x = Math.round((clientWidth - diameter) / 2 + 42.0 * scale);
      const y = Math.round((clientHeight - diameter) / 2 + 119.0 * scale);
      const width = Math.round(166.0 * scale), height = Math.round(28.0 * scale);
      win.SetWindowPos(edit, 0n, x, y, width, height, 0x0014); // SWP_NOACTIVATE | SWP_NOZORDER
    }
    function readEditText() {
      if (!edit) return;
      const length = win.i32.GetWindowTextLengthW(edit);
      const buffer = new Uint16Array(length + 1);
      win.i32.GetWindowTextW(edit, buffer.buffer, length + 1);
      app.state.edit = readWide(buffer.buffer, length);
      app.requestDraw();
    }
    function hideEdit() {
      if (!edit) return;
      win.ShowWindow(edit, 0);
      if (window && !closed) win.SetFocus(window);
    }
    function geometry() {
      const rectangle = Native.buffer(16);
      app.check(win.GetWindowRect(window, rectangle), 'GetWindowRect');
      const [left, top, right, bottom] = new Int32Array(rectangle);
      return [left, top, right - left, bottom - top];
    }
    function mousePosition() {
      const point = new Int32Array(2);
      app.check(win.GetCursorPos(point.buffer), 'GetCursorPos');
      return Array.from(point);
    }
    function saveSettings(topmost = app.state.topmost) {
      if (app.selfTest || !window || closed) return;
      const bounds = geometry();
      app.recordWindowGeometry(bounds);
      values.set([...bounds, Number(topmost)]);
      app.check(
        win.RegSetKeyValueW(currentUser, settingsKey, settingsName, 3, settings, settings.byteLength) === 0,
        'Save window settings',
      ); // REG_BINARY
    }
    function windowProcedure(handle, message, word, parameter) {
      if (message === 0x0006 && app.dismissOnBlur) { // WM_ACTIVATE
        if ((word & 0xffffn) !== 0n) focused = true;
        else if (focused) { app.quit(); return 0n; }
      }
      if (message === 0x0047 && window && !win.IsIconic(window)) saveSettings(); // WM_WINDOWPOSCHANGED
      if (message === 0x0002) {
        // WM_DESTROY
        closed = true;
        app.window = null;
        win.void.PostQuitMessage(0);
        return 0n;
      }
      if (message === 0x0010) {
        saveSettings();
        win.DestroyWindow(handle);
        return 0n;
      } // WM_CLOSE
      if (message === 0x0113) {
        win.KillTimer(window, 1n);
        app.pollReload();
        if (!app.reloadMonitor?.requested) { app.tick(); app.rescheduleTick(); }
        return 0n;
      } // WM_TIMER
      if (message === 0x0111 && edit &&
          Number(BigInt.asUintN(16, word)) === editId &&
          Number(BigInt.asUintN(16, word >> 16n)) === 0x0300) { // EN_CHANGE
        readEditText();
        return 0n;
      }
      if (message === 0x0100) { // WM_KEYDOWN carries virtual keys, not characters.
        const key = Number(word);
        if (key === app.KEY.escape || key === app.KEY.return || key === app.KEY.backspace || key === 0x2e) {
          app.key(key === 0x2e ? app.KEY.delete : key);
          return 0n;
        }
      }
      if (message === 0x0102) { // TranslateMessage supplies layout-aware WM_CHAR.
        const code = Number(word);
        if (code >= 32) {
          if (app.isTextEditing()) app.textInput(String.fromCharCode(code));
          else app.key(code);
        }
        return 0n;
      }
      if (message === 0x0201 && window) { // WM_LBUTTONDOWN
        pressed = {position: mousePosition(), bounds: geometry(), dragged: false,
          x: Number(BigInt.asIntN(16, parameter)), y: Number(BigInt.asIntN(16, parameter >> 16n))};
        win.ptr.SetCapture(handle);
        return 0n;
      }
      if (message === 0x0200 && pressed && (word & 1n)) { // WM_MOUSEMOVE / MK_LBUTTON
        const position = mousePosition();
        const dx = position[0] - pressed.position[0], dy = position[1] - pressed.position[1];
        if (!pressed.dragged && Math.hypot(dx, dy) < 5) return 0n;
        pressed.dragged = true;
        win.SetWindowPos(handle, 0n, pressed.bounds[0] + dx, pressed.bounds[1] + dy,
          0, 0, 0x0015); // SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE
        return 0n;
      }
      if (message === 0x0215) pressed = null; // WM_CAPTURECHANGED
      if (message === 0x0202) {
        // WM_LBUTTONUP, signed client coordinates
        const start = pressed;
        pressed = null;
        if (start) win.ReleaseCapture();
        const x = Number(BigInt.asIntN(16, parameter));
        const y = Number(BigInt.asIntN(16, parameter >> 16n));
        if (!start || !start.dragged) app.click(start ? start.x : x, start ? start.y : y);
        return 0n;
      }
      if (message === 0x0084 && window) {
        // WM_NCHITTEST: rim resizes, lower face drags
        const [left, top, w, h] = geometry();
        const x = Number(BigInt.asIntN(16, parameter)) - left;
        const y = Number(BigInt.asIntN(16, parameter >> 16n)) - top;
        const sector = app.rimSector(x, y, w, h);
        if (sector >= 0) return BigInt([11, 17, 15, 16, 10, 13, 12, 14][sector]);
        if (!app.state.menu && !app.state.overlay && y > h * 0.82 && y < h * 0.88) return 2n; // HTCAPTION
        return 1n; // HTCLIENT
      }
      if (message === 0x0005 && window) {
        // WM_SIZE: circular input/window region
        const bounds = Native.buffer(16);
        win.GetClientRect(window, bounds);
        const [, , w, h] = new Int32Array(bounds);
        const diameter = Math.min(w, h);
        const region = app.fullWindowInput ? win.ptr.CreateRectRgn(0, 0, w, h) : win.ptr.CreateEllipticRgn(
          ((w - diameter) / 2) | 0,
          ((h - diameter) / 2) | 0,
          ((w + diameter) / 2) | 0,
          ((h + diameter) / 2) | 0,
        );
        // Successful SetWindowRgn transfers ownership to the window manager.
        if (!win.SetWindowRgn(window, region, true)) win.DeleteObject(region);
        updateEditPosition();
        // Repaint at the new size inside the native resize loop, rather than
        // leaving a stretched or partially exposed old frame until WM_PAINT.
        win.RedrawWindow(window, null, null, 0x0101); // RDW_INVALIDATE | RDW_UPDATENOW
        return 0n;
      }
      if (message === 0x0214) { // WM_SIZING: preserve the app's drawing aspect.
        const rectangle = new Int32Array(4);
        const address = Native.pointer(parameter);
        msvcrt.ptr.memcpy(rectangle.buffer, address, 16n);
        const edge = Number(word);
        const width = rectangle[2] - rectangle[0], height = rectangle[3] - rectangle[1];
        const ratio = app.aspectRatio ?? 1;
        const targetWidth = Math.max(180, Math.min(2048,
          edge === 3 || edge === 6 ? height * ratio : width));
        const targetHeight = Math.round(targetWidth / ratio);
        if (edge === 1 || edge === 4 || edge === 7) rectangle[0] = rectangle[2] - Math.round(targetWidth);
        else rectangle[2] = rectangle[0] + Math.round(targetWidth);
        if (edge === 3 || edge === 4 || edge === 5) rectangle[1] = rectangle[3] - targetHeight;
        else rectangle[3] = rectangle[1] + targetHeight;
        msvcrt.ptr.memcpy(address, rectangle.buffer, 16n);
        return 1n;
      }
      if (message === 0x0014) return 1n; // WM_ERASEBKGND: GDI+ paints the whole client area.
      if (message === 0x000f) {
        // WM_PAINT; PAINTSTRUCT is 72 bytes on Win64
        const paint = Native.buffer(72);
        const device = win.ptr.BeginPaint(handle, paint);
        try {
          const bounds = Native.buffer(16);
          win.GetClientRect(handle, bounds);
          const [, , w, h] = new Int32Array(bounds);
          app.drawing.paint(device, w, h);
        } finally {
          win.EndPaint(handle, paint);
        }
        return 0n;
      }
      return win.i64.DefWindowProcW(handle, message, word, parameter);
    }
    const procedure = Native.callback.i64(null, Native.u32(0), Native.u64(0n), 0n, app.guarded(windowProcedure, 0n));
    // WNDCLASSW, Win64 layout. These buffers and the callback live until unregister.
    const windowClass = Native.buffer(72),
      fields = new DataView(windowClass);
    fields.setBigUint64(8, Native.address(procedure), true);
    fields.setBigUint64(24, Native.address(instance), true);
    fields.setBigUint64(40, Native.address(win.ptr.LoadCursorW(null, 32512n)), true); // IDC_ARROW
    fields.setBigUint64(64, Native.address(className), true);
    app.check(win.RegisterClassW(windowClass), 'RegisterClassW');
    app.quit = () => {
      if (window && !closed) {
        saveSettings();
        win.DestroyWindow(window);
      }
    };
    try {
      const workArea = Native.buffer(16);
      app.check(win.SystemParametersInfoW(48, 0, workArea, 0), 'Desktop work area'); // SPI_GETWORKAREA
      const [left, top, right, bottom] = new Int32Array(workArea);
      const restored =
        haveSettings && app.fitGeometry(Array.from(values).slice(0, 4), [left, top, right - left, bottom - top]);
      const [x, y, w, h] = app.placeWindow(restored || [left + 80, top + 80, 360, 360],
        [left, top, right - left, bottom - top]);
      window = win.ptr.CreateWindowExW(
        app.transparent ? 0x00080000 : 0, // WS_EX_LAYERED for color-keyed native overlays.
        className,
        wide(app.windowTitle ?? app.title),
        Native.u32(0x80000000),
        x,
        y,
        w,
        h,
        null,
        0n,
        instance,
        null,
      ); // WS_POPUP
      app.check(!Native.isNull(window), 'CreateWindowExW');
      app.window = window;
      app.minimize = () => win.ShowWindow(window, 6);
      app.isMinimized = () => Boolean(win.IsIconic(window));
      if (app.transparent) app.check(win.SetLayeredWindowAttributes(window, 0, 255, 1), 'Transparent overlay');
      app.raise = () => { win.ShowWindow(window, win.IsIconic(window) ? 9 : 5); recoverWindowsWindow(window, win); win.SetForegroundWindow(window); };
      app.showThemeDialog = (settings, select, edit) => showThemeDialog(window, settings, select, edit);
      setWindowIcon(window, app);
      edit = win.ptr.CreateWindowExW(
        0x00000200, // WS_EX_CLIENTEDGE
        wide('EDIT'),
        wide(''),
        0x40000000 | 0x00000080 | 0x00010000, // WS_CHILD | ES_AUTOHSCROLL | WS_TABSTOP
        0, 0, 1, 1,
        window,
        BigInt(editId),
        instance,
        null,
      );
      app.check(!Native.isNull(edit), 'CreateWindowExW EDIT');
      win.i64.SendMessageW(edit, 0x0030, Native.address(win.ptr.GetStockObject(17)), 1n); // WM_SETFONT
      editProcedure = Native.callback.i64(null, Native.u32(0), Native.u64(0n), 0n, (handle, message, word, parameter) => {
        if (message === 0x0100) {
          const keyCode = Number(word);
          if (keyCode === app.KEY.return) {
            app.acceptText();
            return 0n;
          }
          if (keyCode === app.KEY.escape) {
            app.cancelText();
            return 0n;
          }
        }
        return win.i64.CallWindowProcW(originalEditProcedure, handle, message, word, parameter);
      });
      originalEditProcedure = win.i64.SetWindowLongPtrW(edit, -4n, Native.address(editProcedure)); // GWLP_WNDPROC
      app.nativeTextInput = true;
      app.openTextEditor = () => {
        if (!edit) return;
        win.SetWindowTextW(edit, wide(app.state.edit));
        updateEditPosition();
        win.ShowWindow(edit, 5);
        win.SetFocus(edit);
        app.requestDraw();
      };
      app.closeTextEditor = hideEdit;
      hideEdit();
      app.state.topmost = !!app.alwaysOnTop || (haveSettings && values[4] === 1);
      app.setTopmost = (enabled) => {
        // HWND_TOPMOST / HWND_NOTOPMOST; SWP_NOSIZE | SWP_NOMOVE.
        app.check(win.SetWindowPos(window, enabled ? -1n : -2n, 0, 0, 0, 0, 3), 'SetWindowPos');
        saveSettings(enabled);
      };
      app.setTopmost(app.state.topmost);
      app.requestDraw = () => win.InvalidateRect(window, null, false);
      win.i64.SendMessageW(window, 0x0005, 0n, 0n); // initial shape
      app.rescheduleTick = () => {
        if (closed) return;
        win.KillTimer(window, 1n);
        const delay = app.reloadDelay(app.tickDelay());
        if (Number.isFinite(delay)) {
          app.check(win.u64.SetTimer(window, 1n, Math.max(1, Math.ceil(delay)), null) !== 0n, 'SetTimer');
        }
      };
      app.rescheduleTick();
      win.ShowWindow(window, 5);
      const message = Native.buffer(48); // MSG, Win64
      let status;
      while ((status = this.nextMessage ? this.nextMessage(message) : win.GetMessageW(message, null, 0, 0)) > 0) {
        if (app.filterChildMessage?.(message)) continue;
        win.TranslateMessage(message);
        win.i64.DispatchMessageW(message);
      }
      app.check(status === 0, 'GetMessageW');
    } finally {
      app.quit();
      app.window = null;
      win.UnregisterClassW(className, instance);
    }
  }
  createListWindow(app) {
    const user = Native.library('user32.dll');
    const kernel = Native.library('kernel32.dll');
    const gdi = Native.library('gdi32.dll');
    const instance = kernel.ptr.GetModuleHandleW(null);
    const className = wide(app.preferences.windowClass);
    const startup = loginStartup(app);
    app.state.startup = startup.enabled();
    const commands = {startup: 207, refresh: 201, top: 202, quit: 203, status: 204, about: 205, theme: 206, log: 208};
    let window = null, list = null, hamburger = null, heading = null, emptyLabel = null;
    const read = memoryReader(Native.library('msvcrt.dll'));
    const theme = app.listAppearance;
    const color = hex => {
      const rgb = parseInt(hex.slice(1), 16);
      return ((rgb & 255) << 16) | (rgb & 0xff00) | (rgb >> 16);
    };
    const colors = Object.fromEntries(Object.entries(theme)
      .filter(([, value]) => typeof value === 'string').map(([name, value]) => [name, color(value)]));
    const brushes = Object.fromEntries(['background', 'header', 'surface', 'hover', 'connected',
      'pending', 'accent', 'pendingAccent', 'weak', 'inactiveSignal',
      'grayBackground', 'grayHeader', 'graySurface', 'grayText', 'grayBorder'].map(name =>
      [name, gdi.ptr.CreateSolidBrush(colors[name])]));
    const pens = Object.fromEntries(['border', 'accent', 'pendingAccent', 'weak', 'grayBorder'].map(name =>
      [name, gdi.ptr.CreatePen(0, 1, colors[name])]));
    const updateDotBrush = gdi.ptr.CreateSolidBrush(color('#d88a00'));
    pens.checkmark = gdi.ptr.CreatePen(0, 2, colors.accent);
    const font = (height, weight) => gdi.ptr.CreateFontW(height, 0, 0, 0, weight, 0, 0, 0,
      1, 0, 0, 5, 0, wide('Segoe UI'));
    const fonts = {name: font(-13, 600), detail: font(-11, 400), header: font(-12, 600)};
    let backgroundBrush = brushes.background;
    let lastAppearance = JSON.stringify(theme);
    const registry = Native.library('advapi32.dll');
    const settingsKey = wide(app.preferences.registry);
    const settingsName = wide('Window');
    const settings = new ArrayBuffer(20); // x, y, width, height, always-on-top
    let settingsReady = false;
    let savedGeometry = '';
    function saveSettings(top = app.state.top) {
      if (app.selfTest || !settingsReady || !window || user.IsIconic(window)) return;
      const rectangle = new ArrayBuffer(16);
      if (!user.GetWindowRect(window, rectangle)) return;
      const [x, y, right, bottom] = new Int32Array(rectangle);
      const values = [x, y, right - x, bottom - y, Number(top)];
      app.recordWindowGeometry(values.slice(0, 4));
      if (values[2] <= 0 || values[3] <= 0) return;
      const signature = values.join(',');
      if (signature === savedGeometry) return;
      new Int32Array(settings).set(values);
      const error = registry.RegSetKeyValueW(-2147483647n, settingsKey, settingsName, 3, settings, 20);
      if (error === 0) savedGeometry = signature;
      else app.report(new Error(`Cannot save window settings (Windows error ${error}).`));
    }
    let closed = false;
    let lastRows = '';
    let lastEmpty = '';
    let lastStale = null;
    function dispatch(command) {
      for (const action of Object.keys(commands)) if (command === commands[action]) app.menu(action);
    }
    function layout(handle) {
      if (!list) return;
      const bounds = new ArrayBuffer(16);
      user.GetClientRect(handle, bounds);
      const fields = new DataView(bounds);
      const width = fields.getInt32(8, true), height = fields.getInt32(12, true);
      // Commit child positions together; no intermediate layout is painted.
      let positions = user.ptr.BeginDeferWindowPos(4);
      app.check(!Native.isNull(positions), 'BeginDeferWindowPos');
      function place(child, x, y, w, h) {
        positions = user.ptr.DeferWindowPos(positions, child, 0n, x, y, w, h, 0x0014);
        app.check(!Native.isNull(positions), 'DeferWindowPos');
      }
      place(heading, 44, 4, Math.max(1, width - 52), 28);
      place(hamburger, 6, 4, 28, 28);
      place(list, 6, 36, Math.max(1, width - 12), Math.max(1, height - 42));
      place(emptyLabel, 6, 36, Math.max(1, width - 12), Math.max(1, height - 42));
      app.check(user.EndDeferWindowPos(positions), 'EndDeferWindowPos');
      user.RedrawWindow(handle, null, null, 0x0185); // invalidate, erase, all children, update now
    }
    function hitTest(handle, parameter) {
      const rectangle = new ArrayBuffer(16);
      user.GetWindowRect(handle, rectangle);
      const [left, top, right, bottom] = new Int32Array(rectangle);
      const x = Number(BigInt.asIntN(16, parameter));
      const y = Number(BigInt.asIntN(16, parameter >> 16n));
      const horizontal = x < left + 6 ? -1 : x >= right - 6 ? 1 : 0;
      const vertical = y < top + 6 ? -1 : y >= bottom - 6 ? 1 : 0;
      if (vertical < 0) return horizontal < 0 ? 13n : horizontal > 0 ? 14n : 12n;
      if (vertical > 0) return horizontal < 0 ? 16n : horizontal > 0 ? 17n : 15n;
      if (horizontal) return horizontal < 0 ? 10n : 11n;
      return y < top + 36 && x >= left + 40 ? 2n : 1n; // caption drag or client
    }
    function drawControl(parameter) {
      // Win64 DRAWITEMSTRUCT: item index at 8, state at 16, HDC at 32, RECT at 40.
      const record = read(Native.pointer(parameter), 64);
      const fields = new DataView(record);
      const dc = Native.pointer(fields.getBigUint64(32, true));
      const rectangle = record.slice(40, 56);
      const bounds = new Int32Array(rectangle);
      if (fields.getUint32(4, true) === 102) { // Hamburger: native button, borderless drawing.
        const pressed = fields.getUint32(16, true) & 1; // ODS_SELECTED
        user.FillRect(dc, rectangle, app.state.stale ? brushes.grayHeader : pressed ? brushes.hover : brushes.header);
        const brush = app.state.stale ? brushes.grayText : brushes.accent;
        const left = Math.floor((bounds[0] + bounds[2]) / 2) - 8;
        const top = Math.floor((bounds[1] + bounds[3]) / 2) - 6;
        for (let line = 0; line < 3; line++) {
          const bar = new Int32Array([left, top + line * 5, left + 16, top + line * 5 + 2]).buffer;
          user.FillRect(dc, bar, brush);
        }
        if (app.updateMenuItems.some(item => item.attention)) {
          const previousBrush = gdi.ptr.SelectObject(dc, updateDotBrush);
          const previousPen = gdi.ptr.SelectObject(dc, gdi.ptr.GetStockObject(8)); // NULL_PEN
          gdi.Ellipse(dc, bounds[2] - 9, bounds[1] + 2, bounds[2] - 3, bounds[1] + 8);
          gdi.ptr.SelectObject(dc, previousPen);
          gdi.ptr.SelectObject(dc, previousBrush);
        }
        const keyboardFocusVisible = !(user.i64.SendMessageW(window, 0x0129, 0n, 0n) & 1n); // WM_QUERYUISTATE, UISF_HIDEFOCUS
        if ((fields.getUint32(16, true) & 0x10) && keyboardFocusVisible) user.DrawFocusRect(dc, rectangle);
        return;
      }
      const row = app.state.rows[fields.getUint32(8, true)];
      if (!row) return;
      const appearance = app.rowAppearance(row);
      const pending = appearance.tone === 'pending', connected = appearance.tone === 'connected';
      const stale = appearance.tone === 'stale', failed = appearance.tone === 'failed';
      user.FillRect(dc, rectangle, stale ? brushes.grayBackground : backgroundBrush);
      let brush = connected ? brushes.connected : brushes.surface;
      if (pending) brush = brushes.pending;
      if (stale) brush = brushes.graySurface;
      const focused = fields.getUint32(16, true) & 0x10; // ODS_FOCUS
      let pen = connected ? pens.accent : pens.border;
      if (pending || focused) pen = pens.pendingAccent;
      if (failed) pen = pens.weak;
      if (stale) pen = pens.grayBorder;
      const oldBrush = gdi.ptr.SelectObject(dc, brush), oldPen = gdi.ptr.SelectObject(dc, pen);
      gdi.RoundRect(dc, bounds[0] + 1, bounds[1] + 2, bounds[2] - 1, bounds[3] - 2, 16, 16);
      gdi.ptr.SelectObject(dc, oldBrush); gdi.ptr.SelectObject(dc, oldPen);
      gdi.SetBkMode(dc, 1); // Transparent text background.
      function text(value, left, top, right, bottom, align, typeface, ink) {
        const oldFont = gdi.ptr.SelectObject(dc, typeface);
        gdi.SetTextColor(dc, ink);
        const area = new Int32Array([left, top, right, bottom]).buffer;
        user.DrawTextW(dc, wide(value), -1, area, 0x8024 | align); // single line, vertically centered, ellipsis
        gdi.ptr.SelectObject(dc, oldFont);
      }
      const bottom = Math.floor((bounds[1] + bounds[3]) / 2) + 8;
      let signalInk = appearance.level <= 1 ? brushes.weak : brushes.accent;
      if (pending) signalInk = brushes.pendingAccent;
      if (stale) signalInk = brushes.grayText;
      const inactiveInk = stale ? brushes.grayBorder : brushes.inactiveSignal;
      for (let bar = 0; bar < 3; bar++) {
        const left = bounds[0] + 10 + bar * 6;
        const area = new Int32Array([left, bottom - 5 - bar * 5, left + 4, bottom]).buffer;
        user.FillRect(dc, area, bar < appearance.level ? signalInk : inactiveInk);
      }
      const middle = bounds[1] + 25;
      text(row.name, bounds[0] + 40, bounds[1] + 6, bounds[2] - 30, middle, 0,
        fonts.name, stale ? colors.grayText : connected ? colors.connectedText : colors.text);
      let detailInk = connected ? colors.accent : colors.muted;
      if (pending) detailInk = colors.pendingAccent;
      if (failed) detailInk = colors.weak;
      if (stale) detailInk = colors.grayMuted;
      text(appearance.detail, bounds[0] + 40, middle - 1, bounds[2] - 30, bounds[3] - 5, 0,
        fonts.detail, detailInk);
      const markX = bounds[2] - 20, markY = Math.floor((bounds[1] + bounds[3]) / 2);
      if (connected) {
        // Draw the check directly so it does not depend on a symbol font.
        const old = gdi.ptr.SelectObject(dc, pens.checkmark);
        gdi.MoveToEx(dc, markX - 4, markY, null);
        gdi.LineTo(dc, markX - 1, markY + 3);
        gdi.LineTo(dc, markX + 5, markY - 4);
        gdi.ptr.SelectObject(dc, old);
      } else if (pending) {
        for (let dot = 0; dot < 3; dot++) user.FillRect(dc,
          new Int32Array([markX - 5 + dot * 4, markY, markX - 3 + dot * 4, markY + 2]).buffer,
          brushes.pendingAccent);
      } else if (failed) {
        text('!', markX - 5, bounds[1], markX + 5, bounds[3], 1, fonts.name, colors.weak);
      }
    }
    function popupMenu() {
      const popup = user.ptr.CreatePopupMenu();
      app.check(!Native.isNull(popup), 'Cannot create menu');
      let checks;
      try {
        checks = menuCheckboxes();
        for (const item of app.nativeMenuItems) {
          // This titled Windows window already has its native Close command.
          if (item.id === 'quit') continue;
          const command = commands[item.id];
          user.AppendMenuW(popup, item.checked ? 8 : 0, BigInt(command), wide(item.label));
          if (item.checked !== undefined) checks.attach(popup, command);
        }
        const updates = installUpdateMenu(app, user, popup, 3, checks,
          () => user.PostMessageW(window, 0x111, 102n, 0n));
        const rectangle = new ArrayBuffer(16);
        user.GetWindowRect(hamburger, rectangle);
        const fields = new DataView(rectangle);
        const command = user.TrackPopupMenu(popup, 0x0100, fields.getInt32(0, true),
          fields.getInt32(12, true), 0, window, null); // return command, align left
        if (!updates.dispatch(command)) {
          dispatch(command);
          if (command && app.nativeMenuItems.some(item => item.checked !== undefined && commands[item.id] === command))
            user.PostMessageW(window, 0x111, 102n, 0n);
        }
      } finally { user.DestroyMenu(popup); checks?.dispose(); }
    }
    const procedure = Native.callback.i64(null, Native.u32(0), Native.u64(0n), 0n, (handle, message, word, parameter) => {
      try {
        if (message === 2) { // WM_DESTROY
          app.window = null;
          closed = true;
          user.KillTimer(handle, 1n);
          user.void.PostQuitMessage(0);
          return 0n;
        }
        if (message === 0x0138 || message === 0x0134) { // static/listbox background
          const dc = Native.pointer(word);
          const isHeading = heading && parameter === Native.address(heading);
          gdi.SetTextColor(dc, app.state.stale ? colors.grayText : isHeading ? colors.accent : colors.muted);
          gdi.SetBkColor(dc, app.state.stale ? (isHeading ? colors.grayHeader : colors.grayBackground)
            : isHeading ? colors.header : colors.background);
          const brush = app.state.stale ? (isHeading ? brushes.grayHeader : brushes.grayBackground)
            : isHeading ? brushes.header : backgroundBrush;
          return BigInt.asIntN(64, Native.address(brush));
        }
        if (message === 0x000f) { // WM_PAINT: compact header with an aqua underline.
          const paint = new ArrayBuffer(72), bounds = new Int32Array(4);
          const dc = user.ptr.BeginPaint(handle, paint);
          try {
            user.GetClientRect(handle, bounds.buffer);
            user.FillRect(dc, bounds.buffer, app.state.stale ? brushes.grayBackground : backgroundBrush);
            user.FillRect(dc, new Int32Array([0, 0, bounds[2], 36]).buffer, app.state.stale ? brushes.grayHeader : brushes.header);
            user.FillRect(dc, new Int32Array([0, 34, bounds[2], 36]).buffer, app.state.stale ? brushes.grayBorder : brushes.accent);
          } finally { user.EndPaint(handle, paint); }
          return 0n;
        }
        if (message === 0x0083) return 0n; // WM_NCCALCSIZE: no native title bar
        if (message === 0x0084) return hitTest(handle, parameter); // WM_NCHITTEST
        if (message === 0x0021) return 1n; // WM_MOUSEACTIVATE: activate without eating the click
        if (message === 0x0232 || message === 0x0010) saveSettings(); // end move/resize or close
        if (message === 0x0047) saveSettings(); // WM_WINDOWPOSCHANGED: also snapping/programmatic moves
        if (message === 5) { layout(handle); return 0n; } // WM_SIZE
        if (message === 0x002b) { drawControl(parameter); return 1n; } // WM_DRAWITEM
        if (message === 0x0113) { app.pollReload(); if (!app.reloadMonitor?.requested) app.tick(); return 0n; } // WM_TIMER
        if (message === 0x0111) { // WM_COMMAND
          const command = Number(word & 0xffffn);
          const notification = Number((word >> 16n) & 0xffffn);
          if (command === 101 && notification === 1) app.choose(Number(user.i64.SendMessageW(list, 0x0188, 0n, 0n)));
          else if (command === 102) popupMenu();
          else dispatch(command);
          return 0n;
        }
        return user.i64.DefWindowProcW(handle, Native.u32(message), word, parameter);
      } catch (error) {
        app.failure = error;
        user.DestroyWindow(handle);
        return 0n;
      }
    });
    // Win64 WNDCLASSW. Referenced buffers and callback outlive the window.
    const windowClass = new ArrayBuffer(72);
    const fields = new DataView(windowClass);
    fields.setBigUint64(8, Native.address(procedure), true);
    fields.setBigUint64(24, Native.address(instance), true);
    fields.setBigUint64(40, Native.address(user.ptr.LoadCursorW(null, 32512n)), true);
    fields.setBigUint64(48, Native.address(backgroundBrush), true);
    fields.setBigUint64(64, Native.address(className), true);
    app.check(user.RegisterClassW(windowClass), 'Cannot register list window');
    // WS_EX_COMPOSITED presents the parent and native children together.
    window = user.ptr.CreateWindowExW(0x02000000, className, wide(app.title), -2113667072, // WS_POPUP | WS_THICKFRAME | WS_CLIPCHILDREN
      -2147483648, -2147483648, 280, 180, null, 0n, instance, null);
    app.window = window;
    app.minimize = () => user.ShowWindow(window, 6);
    app.isMinimized = () => Boolean(user.IsIconic(window));
    setWindowIcon(window, app);
    app.check(!Native.isNull(window), 'Cannot create list window');
    app.raise = () => { user.ShowWindow(window, user.IsIconic(window) ? 9 : 5); recoverWindowsWindow(window, user); user.SetForegroundWindow(window); };
    function control(kind, text, style, x, y, width, height, id) {
      const handle = user.ptr.CreateWindowExW(0, wide(kind), wide(text), style,
        x, y, width, height, window, id, instance, null);
      app.check(!Native.isNull(handle), `Cannot create ${kind}`);
      user.i64.SendMessageW(handle, 0x0030, Native.address(gdi.ptr.GetStockObject(17)), 1n);
      return handle;
    }
    heading = control('STATIC', app.title, 0x50004200, 16, 20, 330, 28, 0n); // centered vertically, ellipsis
    user.i64.SendMessageW(heading, 0x0030, Native.address(fonts.header), 1n);
    hamburger = control('BUTTON', '☰', 0x5001000b, 366, 12, 42, 32, 102n); // BS_OWNERDRAW
    app.setUpdateAttention = () => user.InvalidateRect(hamburger, null, false);
    list = control('LISTBOX', '', 0x50210051, 16, 60, 392, 280, 101n); // borderless, notify, owner-draw fixed rows, accessible strings
    emptyLabel = control('STATIC', app.emptyMessage(), 0x50004201, 6, 36, 268, 138, 0n);
    user.i64.SendMessageW(list, 0x01a0, 0n, BigInt(theme.rowHeight)); // LB_SETITEMHEIGHT
    layout(window);
    const settingsSize = new Uint32Array([20]).buffer;
    if (!app.selfTest && registry.RegGetValueW(-2147483647n, settingsKey, settingsName, 8, null, settings, settingsSize) === 0 &&
        new Uint32Array(settingsSize)[0] === 20) {
      const [x, y, width, height, top] = new Int32Array(settings);
      if (width > 0 && height > 0 && width <= 8192 && height <= 8192) {
        app.state.top = top === 1;
        user.SetWindowPos(window, app.state.top ? -1n : -2n, x, y, width, height, 0);
      }
    }
    if (!app.selfTest) {
      const bounds = new Int32Array(4), area = new Int32Array(4);
      user.GetWindowRect(window, bounds.buffer);
      user.SystemParametersInfoW(0x0030, 0, area.buffer, 0);
      const frame = app.placeWindow([bounds[0], bounds[1], bounds[2] - bounds[0], bounds[3] - bounds[1]],
        [area[0], area[1], area[2] - area[0], area[3] - area[1]]);
      user.SetWindowPos(window, app.state.top ? -1n : -2n, ...frame, 0);
    }
    settingsReady = true;
    return {
      render() {
        if (closed) return;
        const nextAppearance = JSON.stringify(theme);
        if (nextAppearance !== lastAppearance) {
          for (const [name, value] of Object.entries(theme)) {
            if (typeof value === 'string') colors[name] = color(value);
          }
          for (const name of Object.keys(brushes)) {
            gdi.DeleteObject(brushes[name]);
            brushes[name] = gdi.ptr.CreateSolidBrush(colors[name]);
          }
          for (const name of Object.keys(pens)) {
            gdi.DeleteObject(pens[name]);
            pens[name] = gdi.ptr.CreatePen(0, name === 'checkmark' ? 2 : 1,
              colors[name === 'checkmark' ? 'accent' : name]);
          }
          backgroundBrush = brushes.background;
          lastAppearance = nextAppearance;
          user.RedrawWindow(window, null, null, 0x85);
        }
        const empty = app.emptyMessage();
        if (empty !== lastEmpty) { user.SetWindowTextW(emptyLabel, wide(empty)); lastEmpty = empty; }
        user.ShowWindow(emptyLabel, app.state.rows.length ? 0 : 5);
        user.ShowWindow(list, app.state.rows.length ? 5 : 0);
        if (lastStale !== app.state.stale) {
          user.RedrawWindow(window, null, null, 0x85); // invalidate background and all child controls
          lastStale = app.state.stale;
        }
        const signature = JSON.stringify(app.state.rows.map(row => [row.id, app.rowTitle(row), app.rowAppearance(row)]));
        if (signature !== lastRows) {
          user.i64.SendMessageW(list, 0x0184, 0n, 0n); // LB_RESETCONTENT
          for (const row of app.state.rows) {
            const title = wide(`${app.rowTitle(row)}, ${app.rowAppearance(row).detail}`);
            user.i64.SendMessageW(list, 0x0180, 0n, Native.address(title)); // LB_ADDSTRING
          }
          lastRows = signature;
        }
        user.EnableWindow(list, !app.state.pending && !app.state.stale);
      },
      showThemeDialog(settings, select, edit) { return showThemeDialog(window, settings, select, edit); },
      showStatus(message) { user.MessageBoxW(window, wide(message), wide(app.title), 0x40); },
      setStartup: startup.set,
      setTop(enabled) {
        app.check(user.SetWindowPos(window, enabled ? -1n : -2n, 0, 0, 0, 0, 3), 'Cannot set window stacking');
        saveSettings(enabled);
      },
      testResize() { user.SetWindowPos(window, 0n, 0, 0, 580, 560, 6); },
      testChoose(index) {
        user.i64.SendMessageW(list, 0x0186, BigInt(index), 0n); // LB_SETCURSEL
        user.i64.SendMessageW(window, 0x0111, 0x00010065n, Native.address(list));
      },
      testMenu(action) { user.i64.SendMessageW(window, 0x0111, BigInt(commands[action]), 0n); },
      close() { if (!closed) { saveSettings(); user.DestroyWindow(window); } },
      run() {
        app.check(user.u64.SetTimer(window, 1n, 100, null) !== 0n, 'Cannot create window timer');
        try {
          user.ShowWindow(window, 5);
          const message = new ArrayBuffer(48);
          let result;
          while ((result = user.GetMessageW(message, null, 0, 0)) > 0) {
            if (!user.IsDialogMessageW(window, message)) {
              user.TranslateMessage(message);
              user.i64.DispatchMessageW(message);
            }
          }
          app.check(result !== -1, 'Windows message loop failed');
        } finally {
          if (!closed) user.DestroyWindow(window);
          user.UnregisterClassW(className, instance);
          for (const object of [updateDotBrush, ...Object.values(brushes), ...Object.values(pens), ...Object.values(fonts)])
            gdi.DeleteObject(object);
        }
      }
    };
  }
}
