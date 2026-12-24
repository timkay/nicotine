import { wide, wideText } from '../text.js';
import { Storage } from '../storage.js';
import { File } from '../file.js';

let sequence = 0;
const ownedWindows = new Map(), pendingDisposals = new Map();
let disposalCallback = null;

function afterWindowDestroyed(user, dispose) {
  if (!disposalCallback) disposalCallback = Native.callback.void(null, 0, 0n, 0,
    (_window, _message, timer) => pendingDisposals.get(timer)?.());
  const timer = user.u64.SetTimer(null, 0n, 1, disposalCallback);
  if (!timer) throw Error('Cannot finish closing native Settings');
  pendingDisposals.set(timer, dispose);
  return timer;
}

// Win64 presenter only. All preference and process actions belong to the model.
// HWNDs/callbacks/buffers stay alive until the window and its class are released.
export function run(model, parentApp = null) {
  const user = Native.library('user32.dll');
  const kernel = Native.library('kernel32.dll');
  const gdi = Native.library('gdi32.dll');
  const memory = Native.library('msvcrt.dll');
  const instance = kernel.ptr.GetModuleHandleW(null);
  const font = gdi.ptr.GetStockObject(17); // borrowed DEFAULT_GUI_FONT
  const className = wide('Nicotine.NativeSettings.' + kernel.GetCurrentProcessId() + '.' + ++sequence);
  const storage = new Storage();
  const geometryPath = storage.userDirectory() + '/settings-native-window.json';
  let window = null, form = null, search = null, status = null, close = null;
  let scopeLabel = null, scopeApp = null, scopeAll = null;
  const scopeAppWidth = Math.min(180, Math.max(72, (model.owner?.title || 'This app').length * 7 + 28));
  const scopeWidth = 58 + scopeAppWidth + 84;
  let done = false, rendering = false, pending = false, failure = null;
  let disposed = false, handedOff = false, closing = false, cleanupTimer = 0n;
  let offset = 0, contentHeight = 0, formHeight = 0, nextId = 100;
  let previous = null;
  const controls = new Map(), sections = [];
  function dispose() {
    if (disposed) return;
    model.report?.close();
    disposed = true;
    if (cleanupTimer) {
      pendingDisposals.delete(cleanupTimer);
      user.KillTimer(null, cleanupTimer); cleanupTimer = 0n;
    }
    if (window && !Native.isNull(window)) {
      user.KillTimer(window, 1n);
      if (user.IsWindow(window)) user.DestroyWindow(window);
    }
    user.UnregisterClassW(className, instance);
    if (window) ownedWindows.delete(Native.address(window));
  }
  function disposeLater() {
    if (disposed || cleanupTimer) return;
    // WM_DESTROY precedes WM_NCDESTROY. Unregister only after the complete
    // destruction stack returns to the caller's existing message loop.
    cleanupTimer = afterWindowDestroyed(user, dispose);
  }
  function requestClose() {
    if (done || closing) return;
    closing = true;
    user.PostMessageW(window, 0x10, 0n, 0n);
  }
  function filterMessage(event) {
    if (done || closing) return false;
    const data = new DataView(event);
    if (data.getUint32(8, true) === 0x100 && data.getBigUint64(16, true) === 13n) {
      const focused = [...controls.values()].find(item => Native.address(item.handle) === data.getBigUint64(0, true));
      if (focused?.row.type === 'text') { commit(focused); return true; }
    }
    return !!user.IsDialogMessageW(window, event);
  }

  // LPARAM is consistently a 64-bit integer, including addresses of buffers.
  function send(handle, message, word = 0n, parameter = 0n) {
    return user.i64.SendMessageW(handle, message, word,
      typeof parameter === 'bigint' ? parameter : Native.address(parameter));
  }
  function text(handle) {
    const buffer = new Uint16Array(user.GetWindowTextLengthW(handle) + 1);
    user.GetWindowTextW(handle, buffer.buffer, buffer.length);
    return wideText(buffer.buffer);
  }
  function child(parent, type, title, style, id) {
    const handle = user.ptr.CreateWindowExW(type === 'EDIT' ? 0x200 : 0,
      wide(type), wide(title), 0x50000000 | style, 0, 0, 1, 1,
      parent, BigInt(id), instance, null);
    if (Native.isNull(handle)) throw Error('Cannot create Settings ' + type);
    send(handle, 0x30, Native.address(font), 1n);
    return handle;
  }
  function refreshSoon() {
    if (!pending && !done) {
      pending = true;
      user.PostMessageW(window, 0x8001, 0n, 0n);
    }
  }
  function act(id, value) {
    model.act(id, value);
    refreshSoon();
  }
  function commit(item) {
    if (!item.dirty) return;
    item.dirty = false;
    act(item.row.id, text(item.handle));
    // A rejected or normalized edit must be reconciled with the model too.
    item.value = undefined;
  }
  function commitFocused() {
    const focus = Native.address(user.ptr.GetFocus());
    for (const item of controls.values()) {
      if (Native.address(item.handle) === focus && item.row.type === 'text') commit(item);
    }
  }
  function move(handle, x, y, width, height) {
    user.MoveWindow(handle, x, y, width, height, true);
  }
  function layout() {
    if (!form) return;
    const rect = new Int32Array(4);
    user.GetClientRect(window, rect.buffer);
    const width = rect[2], height = rect[3];
    const scopeX = Math.round((width - scopeWidth) / 2);
    move(search, 84, 16, Math.max(40, scopeX - 100), 26);
    move(scopeLabel, scopeX, 20, 54, 22);
    move(scopeApp, scopeX + 58, 16, scopeAppWidth, 26);
    move(scopeAll, scopeX + 58 + scopeAppWidth, 16, 84, 26);
    // Persistent left navigation; results and section controls share the pane to its right.
    sections.forEach((item, index) => move(item.handle, 20, 58 + index * 42, 144, 34));
    formHeight = Math.max(80, height - 132);
    move(form, 184, 54, Math.max(240, width - 204), formHeight);
    move(status, 20, height - 68, Math.max(160, width - 150), 56);
    move(close, width - 110, height - 48, 90, 30);
    const formWidth = Math.max(216, width - 228);
    let y = 8;
    for (const item of controls.values()) {
      const row = item.row;
      item.y = y;
      if (row.type === 'label') {
        // Allow wrapping of explanatory text at narrow window sizes.
        item.height = Math.max(28, Math.ceil(row.label.length * 7 / formWidth) * 20 + 8);
        move(item.handle, 8, y - offset, formWidth - 16, item.height);
      } else if (row.type === 'separator') {
        item.height = 9;
        move(item.handle, 8, y - offset, formWidth - 16, 1);
      } else if (row.type === 'text' || row.type === 'choice') {
        item.height = 62;
        move(item.label, 8, y - offset, formWidth - 16, 22);
        move(item.handle, 8, y + 24 - offset, formWidth - 16, row.type === 'choice' ? 240 : 26);
      } else {
        item.height = 40;
        move(item.handle, 8, y - offset, row.type === 'button' ? Math.min(380, formWidth - 16) : formWidth - 16, 30);
      }
      y += item.height;
    }
    contentHeight = y;
    const bounded = Math.max(0, Math.min(offset, contentHeight - formHeight));
    if (bounded !== offset) { offset = bounded; layout(); return; }
    const info = new Int32Array([28, 7, 0, contentHeight - 1, formHeight, offset, 0]);
    user.SetScrollInfo(form, 1, info.buffer, true);
  }
  function reveal(item) {
    if (item.y < offset) offset = item.y;
    else if (item.y + item.height > offset + formHeight) offset = item.y + item.height - formHeight;
    else return;
    layout();
  }
  function refresh() {
    if (done) return;
    if (model.appSession?.presenterShouldClose()) {
      user.PostMessageW(window, 0x10, 0n, 0n);
      return;
    }
    const snapshot = model.snapshot();
    rendering = true;
    try {
      user.EnableWindow(scopeLabel, snapshot.scope?.enabled === true);
      user.EnableWindow(scopeApp, snapshot.scope?.appEnabled === true);
      user.EnableWindow(scopeAll, snapshot.scope?.allEnabled === true);
      send(scopeApp, 0xf1, snapshot.scope?.value === 'app' ? 1n : 0n);
      send(scopeAll, 0xf1, snapshot.scope?.value === 'all' ? 1n : 0n);
      if ((!previous || snapshot.query !== previous.query) && text(search) !== snapshot.query)
        user.SetWindowTextW(search, wide(snapshot.query));
      if (!previous || snapshot.section !== previous.section || snapshot.query !== previous.query) {
        offset = 0;
        for (const item of sections) send(item.handle, 0xf1, snapshot.section === item.id && !snapshot.query ? 1n : 0n);
      }
      const message = [snapshot.error, snapshot.notice].filter(Boolean).join('\n');
      if (!previous || message !== [previous.error, previous.notice].filter(Boolean).join('\n'))
        user.SetWindowTextW(status, wide(message));
      const wanted = new Set(snapshot.rows.map(row => row.id));
      let relayout = !previous || snapshot.section !== previous.section || snapshot.query !== previous.query;
      for (const [id, item] of controls) {
        if (wanted.has(id) && snapshot.rows.find(row => row.id === id).type === item.row.type) continue;
        user.DestroyWindow(item.handle);
        if (item.label) user.DestroyWindow(item.label);
        controls.delete(id);
        relayout = true;
      }
      const ordered = [];
      for (const row of snapshot.rows) {
        let item = controls.get(row.id);
        if (!item) {
          item = {row, id:nextId++, dirty:false};
          if (row.type === 'text' || row.type === 'choice') item.label = child(form, 'STATIC', row.label, 0, 0);
          const type = row.type === 'text' ? 'EDIT' : row.type === 'choice' ? 'COMBOBOX' : ['label','separator'].includes(row.type) ? 'STATIC' : 'BUTTON';
          const style = row.type === 'separator' ? 0x10 : row.type === 'text' ? 0x10080 : row.type === 'choice' ? 0x210003 : row.type === 'check' ? (row.id === 'debug-category:all' ? 0x14006 : 0x14003) : row.type === 'button' ? 0x14000 : 0;
          item.handle = child(form, type, row.type === 'text' || row.type === 'choice' ? '' : row.label, style, item.id);
          controls.set(row.id, item);
          relayout = true;
        }
        if (row.label !== item.row.label) {
          user.SetWindowTextW(item.label || item.handle, wide(row.label));
          relayout = true;
        }
        if (item.enabled !== (row.enabled !== false)) {
          item.enabled = row.enabled !== false;
          user.EnableWindow(item.handle, item.enabled);
        }
        if (row.type === 'choice' && JSON.stringify(row.options) !== item.options) {
          send(item.handle, 0x14b); // CB_RESETCONTENT
          for (const option of row.options) send(item.handle, 0x143, 0n, wide(option.label));
          item.options = JSON.stringify(row.options);
          item.value = undefined;
        }
        if ((item.value !== row.value || item.mixed !== row.mixed) && !item.dirty) {
          if (row.type === 'text') user.SetWindowTextW(item.handle, wide(String(row.value ?? '')));
          if (row.type === 'check') send(item.handle, 0xf1, row.mixed ? 2n : row.value ? 1n : 0n);
          if (row.type === 'choice') send(item.handle, 0x14e, BigInt(row.options.findIndex(option => option.value === row.value)));
          item.value = row.value;
          item.mixed = row.mixed;
        }
        item.row = row;
        ordered.push([row.id, item]);
      }
      if (JSON.stringify([...controls.keys()]) !== JSON.stringify(ordered.map(([id]) => id))) relayout = true;
      controls.clear();
      for (const [id, item] of ordered) controls.set(id, item);
      previous = snapshot;
      if (relayout) {
        // Keep keyboard/accessibility order aligned with visual row order after
        // conditional rows are inserted (for example Custom theme fields).
        let after = 0n; // HWND_TOP
        for (const item of controls.values()) {
          for (const handle of [item.label, item.handle].filter(Boolean)) {
            user.SetWindowPos(handle, after, 0, 0, 0, 0, 0x13);
            after = Native.address(handle);
          }
        }
        layout();
      }
    } finally { rendering = false; }
  }
  function command(word) {
    const id = Number(word & 0xffffn), event = Number((word >> 16n) & 0xffffn);
    if (rendering) return;
    if (id === 10 && event === 0x300) { act('search', text(search)); return; }
    if (id === 2 && event === 0) { user.PostMessageW(window, 0x10, 0n, 0n); return; }
    if ((id === 11 || id === 12) && event === 0) {
      commitFocused(); act('scope', id === 11 ? 'app' : 'all'); return;
    }
    const section = sections.find(item => item.command === id);
    if (section && event === 0) { commitFocused(); act('section', section.id); return; }
    const item = [...controls.values()].find(item => item.id === id);
    if (!item) return;
    const row = item.row;
    if (row.type === 'text') {
      if (event === 0x300) item.dirty = true; // EN_CHANGE
      if (event === 0x200) commit(item); // EN_KILLFOCUS
      if (event === 0x100) reveal(item); // EN_SETFOCUS
    } else if (row.type === 'choice' && event === 1) {
      const option = row.options[Number(send(item.handle, 0x147))];
      if (option) act(row.id, option.value);
    } else if (row.type === 'check' && event === 0) act(row.id, row.mixed || send(item.handle, 0xf0) === 1n);
    else if (row.type === 'button' && event === 0) {
      if (row.id === 'quit-all') {
        const confirmation = model.confirmation();
        // MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2: cancellation is default.
        if (user.MessageBoxW(window, wide(confirmation.text), wide(confirmation.title), 0x134) === 6)
          act(confirmation.action, confirmation.keys);
      } else act(row.id);
    }
    if ((row.type === 'choice' && event === 3) || ((row.type === 'check' || row.type === 'button') && event === 6)) reveal(item);
  }
  function message(handle, code, word, parameter) {
    if (code === 0x111) { command(word); return 0n; }
    if (code === 0x113 || code === 0x8001) { pending = false; refresh(); return 0n; }
    if (code === 5 && window && Native.address(handle) === Native.address(window)) { layout(); return 0n; }
    if (code === 0x24) { // MINMAXINFO.ptMinTrackSize, in the Win32 message buffer
      memory.void.memcpy(Native.pointer(parameter + 24n), new Int32Array([Math.max(500, scopeWidth + 280), 360]).buffer, 8n);
      return 0n;
    }
    if (code === 0x115 || code === 0x20a) {
      if (code === 0x20a) offset -= Number(BigInt.asIntN(16, word >> 16n)) / 120 * 60;
      else {
        const action = Number(word & 0xffffn);
        if (action === 0) offset -= 30;
        if (action === 1) offset += 30;
        if (action === 2) offset -= formHeight;
        if (action === 3) offset += formHeight;
        if (action === 4 || action === 5) {
          const info = new Int32Array([28, 16, 0, 0, 0, 0, 0]);
          user.GetScrollInfo(form, 1, info.buffer);
          offset = info[6];
        }
      }
      offset = Math.max(0, Math.min(offset, contentHeight - formHeight));
      layout(); return 0n;
    }
    if (code === 0x10) {
      commitFocused();
      if (!user.IsIconic(window)) {
        const rect = new Int32Array(4);
        user.GetWindowRect(window, rect.buffer);
        try { storage.writeText(geometryPath, JSON.stringify([...rect])); }
        catch (error) { console.error('Settings window position: ' + error.message); }
      }
      user.DestroyWindow(window); return 0n;
    }
    if (code === 2 && Native.address(handle) === Native.address(window)) {
      done = true;
      user.KillTimer(window, 1n);
      if (parentApp) disposeLater();
      return 0n;
    }
    return user.i64.DefWindowProcW(handle, code, word, parameter);
  }
  const procedure = Native.callback.i64(null, Native.u32(0), Native.u64(0n), 0n,
    (handle, code, word, parameter) => {
      try { return message(handle, code, word, parameter); }
      catch (error) {
        failure = error;
        if (parentApp) { console.error('Settings: ' + error.message); requestClose(); }
        else done = true;
        return 0n;
      }
    });
  const type = new ArrayBuffer(72), fields = new DataView(type);
  fields.setBigUint64(8, Native.address(procedure), true);
  fields.setBigUint64(24, Native.address(instance), true);
  fields.setBigUint64(40, Native.address(user.ptr.LoadCursorW(null, 32512n)), true);
  fields.setBigUint64(48, 16n, true); // COLOR_BTNFACE + 1
  fields.setBigUint64(64, Native.address(className), true);
  if (!user.RegisterClassW(type)) throw Error('Cannot register native Settings');
  try {
    let bounds = [100, 100, 860, 780];
    try {
      const saved = JSON.parse(File.open(geometryPath).text());
      if (Array.isArray(saved) && saved.length === 4 && saved.every(Number.isInteger) && saved[2] - saved[0] >= 500 && saved[3] - saved[1] >= 360) bounds = saved;
    } catch (_) {}
    // A saved monitor may have been disconnected since the last launch.
    const monitor = user.ptr.MonitorFromRect(new Int32Array(bounds).buffer, 2);
    const info = new Int32Array(10); info[0] = 40;
    if (user.GetMonitorInfoW(monitor, info.buffer)) {
      const width = Math.min(bounds[2] - bounds[0], info[7] - info[5]);
      const height = Math.min(bounds[3] - bounds[1], info[8] - info[6]);
      const x = Math.max(info[5], Math.min(bounds[0], info[7] - width));
      const y = Math.max(info[6], Math.min(bounds[1], info[8] - height));
      bounds = [x, y, x + width, y + height];
    }
    window = user.ptr.CreateWindowExW(0x10000, className, wide(model.title), 0x02cf0000,
      bounds[0], bounds[1], bounds[2] - bounds[0], bounds[3] - bounds[1], null, 0n, instance, null);
    if (Native.isNull(window)) throw Error('Cannot create native Settings window');
    if (parentApp?.window && user.IsWindow(parentApp.window)) {
      user.i64.SetWindowLongPtrW(window, -8, Native.address(parentApp.window));
    } else if (model.owner?.windowParent?.startsWith('win32:')) {
      const parent = BigInt(model.owner.windowParent.slice(6));
      if (user.IsWindow(parent)) user.i64.SetWindowLongPtrW(window, -8, parent);
    }
    const label = child(window, 'STATIC', '&Search', 0, 0);
    move(label, 20, 20, 60, 22);
    search = child(window, 'EDIT', '', 0x10080, 10);
    scopeLabel = child(window, 'STATIC', 'Apply to', 0, 0);
    scopeApp = child(window, 'BUTTON', model.owner?.title || 'This app', 0x30009, 11);
    scopeAll = child(window, 'BUTTON', 'All apps', 0x10009, 12);
    for (const {id, title} of model.sections) {
      const command = 20 + sections.length;
      // Manual check state comes from the model; no auto-radio group traversal
      // across the nested WS_EX_CONTROLPARENT form.
      sections.push({id, command, handle:child(window, 'BUTTON', title, 0x11002 | (sections.length ? 0 : 0x20000), command)});
    }
    // WS_EX_CONTROLPARENT makes Tab navigation recurse into the clipped form.
    form = user.ptr.CreateWindowExW(0x10000, className, wide('Settings form'), 0x50200000,
      0, 0, 1, 1, window, 30n, instance, null);
    if (Native.isNull(form)) throw Error('Cannot create Settings form');
    status = child(window, 'STATIC', '', 0, 0);
    close = child(window, 'BUTTON', '&Close', 0x10000, 2);
    refresh();
    layout();
    user.ShowWindow(window, 5);
    user.ptr.SetFocus(search);
    // NULL selects WM_TIMER delivery to our WndProc. A no-op callback would
    // consume the timer instead, preventing snapshot polling.
    if (!user.u64.SetTimer(window, 1n, 1000, null)) throw Error('Cannot poll Settings');
    if (parentApp) {
      handedOff = true;
      const session = {
        nativeReferences: {procedure},
        get closed() { return done || closing; },
        show(section) {
          if (done || closing) return false;
          if (section) model.act('section', section);
          refresh(); user.ShowWindow(window, 5); user.SetForegroundWindow(window);
          return true;
        },
        close: requestClose,
        filterMessage,
      };
      // Keep the WndProc alive even if the owner clears its handle immediately
      // after posting Close. Deferred disposal removes this last reference.
      ownedWindows.set(Native.address(window), session);
      return session;
    }
    const event = new ArrayBuffer(48);
    while (!done) {
      const result = user.GetMessageW(event, null, 0, 0);
      if (result === -1) throw Error('Settings message loop failed');
      if (!result) { user.PostQuitMessage(new DataView(event).getInt32(16, true)); break; }
      if (filterMessage(event)) continue;
      user.TranslateMessage(event);
      user.i64.DispatchMessageW(event);
    }
    if (failure) throw failure;
  } finally {
    if (!handedOff) dispose();
  }
}
