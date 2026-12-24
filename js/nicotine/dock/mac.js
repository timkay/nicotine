import {DockGuest} from './guest.js';
import {DockRegistry, readRecord} from './registry.js';

// AppKit cannot reparent another process's NSView. Cooperating guests keep
// their own borderless windows over Dock's content area; no input is proxied.
export function installMacDock(app, window, {rectangle, rectangleType, save, chrome}) {
  if (!app.dockable || app.sessionMode) return null;
  let saved = null, stamp = null, placementStamp = null;
  const graphics = Native.library('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics');
  const foundation = Native.library('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
  const objc = Native.library('/usr/lib/libobjc.A.dylib');
  const workspaceClass = Native.objc(objc.ptr.objc_getClass('NSWorkspace'));
  const workspace = Native.objc(workspaceClass.ptr.sharedWorkspace());
  function activePID() {
    const front = workspace.ptr.frontmostApplication();
    return Native.isNull(front) ? 0 : Native.objc(front).processIdentifier();
  }
  function belowHost(number) {
    // Occlusion describes visible pixels, not ordering. Dock's transparent
    // content can leave a guest "visible" while the guest is behind Dock.
    const windows = graphics.ptr.CGWindowListCreate(4, number); // on-screen below host
    if (Native.isNull(windows)) return false;
    try {
      const range = Native.struct(['i64', 'i64'],
        new BigInt64Array([0n, foundation.i64.CFArrayGetCount(windows)]).buffer);
      return !!foundation.u8.CFArrayContainsValue(windows, range, window.i64.windowNumber());
    } finally { foundation.void.CFRelease(windows); }
  }
  const native = {
    show() { window.void.orderFrontRegardless(); },
    attach() {
      saved = {frame:[...new Float64Array(window.frame.returns(rectangleType)())],
        style:window.u64.styleMask(), shadow:!!window.u8.hasShadow(), level:window.i64.level()};
      window.void['orderOut:'](null);
      window.void['setStyleMask:'](0n);
      window.void['setHasShadow:'](false);
      chrome(true);
      stamp = null; placementStamp = null;
    },
    detach(hidden) {
      if (!saved) return;
      window.void['orderOut:'](null);
      window.void['setStyleMask:'](saved.style);
      window.void['setHasShadow:'](saved.shadow);
      window.void['setLevel:'](saved.level);
      window.void['setFrame:display:'](rectangle(...saved.frame), true);
      chrome(false);
      saved = null; stamp = null; placementStamp = null;
      if (!hidden) this.show();
    },
    poll() {
      if (!guest.host || !saved) return;
      const host = readRecord(guest.registry.path('host'));
      if (!host || host.pid !== guest.host.pid || host.startTime !== guest.host.startTime) return;
      const layout = host.layout;
      if (!layout || !Array.isArray(layout.frame) || layout.frame.length !== 4 ||
          !layout.frame.every(Number.isFinite) || layout.frame[2] <= 0 || layout.frame[3] <= 0) return;
      if (!Number.isSafeInteger(host.windowNumber) || host.windowNumber <= 0) return;
      const next = JSON.stringify([layout, host.selected === guest.id, host.windowNumber]);
      if (next === stamp) {
        // AppKit normally keeps an inactive app below another app's key
        // window. The selected guest must cross that boundary when Dock is
        // active, without activating the guest or taking keyboard focus.
        if (host.selected === guest.id && layout.visible && layout.hostActive &&
            activePID() === host.pid && belowHost(host.windowNumber))
          window.void.orderFrontRegardless();
        return;
      }
      stamp = next;
      const placement = JSON.stringify([layout.frame, layout.top, layout.visible, host.selected === guest.id, host.windowNumber]);
      const samePlacement = placement === placementStamp;
      placementStamp = placement;
      if (host.selected !== guest.id || !layout.visible) { window.void['orderOut:'](null); return; }
      if (!samePlacement) {
        window.void['setLevel:'](BigInt(layout.top ? 3 : 0));
        window.void['setFrame:display:'](rectangle(...layout.frame), true);
      }
      // Cooperating apps may raise the guest while their group is active.
      // When an unrelated app is active, preserve Dock's background position.
      if (layout.active && [host.pid, guest.record.pid].includes(activePID())) window.void.orderFrontRegardless();
      else if (!samePlacement)
        window.void['orderWindow:relativeTo:'](1n, BigInt(host.windowNumber));
    }
  };
  save();
  const guest = new DockGuest(app, native);
  guest.open();
  return guest;
}

export function installMacDockHost(app, window, {rectangle, rectangleType, object, cls}) {
  if (!app.dockHost) return null;
  const registry = app.registry || new DockRegistry();
  const c = Native.library('/usr/lib/libSystem.B.dylib');
  // EVFILT_VNODE notices atomic record replacements, avoiding idle scans.
  const descriptor = c.open(registry.root, 0x8000); // O_EVTONLY
  const queue = c.kqueue();
  if (descriptor < 0 || queue < 0) {
    if (descriptor >= 0) c.close(descriptor);
    if (queue >= 0) c.close(queue);
    throw Error('Cannot watch Dock registrations');
  }
  const change = new ArrayBuffer(32), fields = new DataView(change);
  fields.setBigUint64(0, BigInt(descriptor), true);
  fields.setInt16(8, -4, true); // EVFILT_VNODE
  fields.setUint16(10, 0x21, true); // EV_ADD | EV_CLEAR
  fields.setUint32(12, 0x7e, true); // write/extend/attribute/link/rename/revoke
  const timeout = new BigInt64Array(2).buffer;
  if (c.kevent(queue, change, 1, null, 0, timeout) < 0) {
    c.close(queue); c.close(descriptor);
    throw Error('Cannot register Dock directory watch');
  }
  let last = null, closed = false, wasActive = false, generation = 0;
  const publish = (selected, rect) => {
    if (closed || app.stopping) return;
    const bounds = new Float64Array(object(window.ptr.contentView()).bounds.returns(rectangleType)());
    const frame = [...new Float64Array(window['convertRectToScreen:'].returns(rectangleType)(
      rectangle(rect.x, bounds[3] - rect.y - rect.height, rect.width, rect.height)))];
    const front = object(cls('NSWorkspace').ptr.sharedWorkspace()).ptr.frontmostApplication();
    const pid = Native.isNull(front) ? 0 : object(front).processIdentifier();
    const active = pid === registry.process.pid || [...app.members.values()].some(record => record.pid === pid);
    if (active && !wasActive) window.void.orderFrontRegardless();
    wasActive = active;
    const record = {...registry.identity(), kind:'host', selected, windowNumber:Number(window.i64.windowNumber()),
      layout:{frame, visible:!!window.u8.isVisible() && !window.u8.isMiniaturized(),
        active, hostActive:pid === registry.process.pid, generation, top:!!app.state.top}};
    const stamp = JSON.stringify(record);
    if (stamp !== last) { registry.write('host', record); last = stamp; }
  };
  app.dockNative = {
    poll() {
      if (closed || !app.ready || app.stopping) return;
      const count = c.kevent(queue, null, 0, new ArrayBuffer(32), 1, timeout);
      if (count < 0) throw Error('Cannot read Dock directory watch');
      if (count) app.scan();
      publish(app.selected, app.rect);
    },
    create() { return String(window.i64.windowNumber()); },
    raised() { generation++; publish(app.selected, app.rect); },
    layout:publish,
    remove() {}, // Shared detach commands restore guest-owned windows.
    close() {
      if (closed) return;
      closed = true;
      c.close(queue); c.close(descriptor);
    }
  };
  return app.dockNative;
}
