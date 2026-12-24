let nextClass = 0;

export class MacEdges {
  constructor(options) {
    this.options = options; this.windows = []; this.views = new Map(); this.callbacks = [];
    this.objc = Native.library('/usr/lib/libobjc.A.dylib');
    this.classes = new Map();
    const type = this.objc.ptr.objc_allocateClassPair(this.objc.ptr.objc_getClass('NSView'), options.className + ++nextClass, 0n);
    options.check(!Native.isNull(type), 'Cannot create edge-strip view');
    for (const [name, result, encoding, handler] of [
      ['acceptsFirstMouse:', 'u8', 'B@:@', () => true],
      ['mouseEntered:', 'void', 'v@:@', self => {
        const strip = this.views.get(String(Native.address(self)));
        if (strip && !strip.blocked && options.enabled() && !this.cls('NSEvent').u64.pressedMouseButtons()) {
          options.dwell.enter(strip.edge, () => {
            if (options.enabled() && !this.cls('NSEvent').u64.pressedMouseButtons()) {
              strip.blocked = true;
              options.activate(strip.edge);
            }
          });
        }
      }],
      ['mouseExited:', 'void', 'v@:@', (self, _selector, event) => {
        const strip = this.views.get(String(Native.address(self)));
        if (!strip) return;
        strip.blocked = false;
        // locationInWindow is the recorded exit, in AppKit's bottom-left points.
        const position = new Float64Array(Native.objc(event).locationInWindow.returns(['f64', 'f64'])());
        const {x, y, width, height} = this.monitor;
        options.dwell.leave(strip.x + position[0] - x, y + height - strip.y - position[1], width, height);
      }],
    ]) {
      const callback = Native.callback.returns(result)(null, null, null, handler);
      this.callbacks.push(callback);
      options.check(this.objc.u8.class_addMethod(type, this.objc.ptr.sel_registerName(name), callback, encoding), 'Cannot add edge-strip event handler');
    }
    this.objc.void.objc_registerClassPair(type);
    this.viewClass = Native.objc(type);
  }
  cls(name) {
    if (!this.classes.has(name)) {
      this.classes.set(name, Native.objc(this.objc.ptr.objc_getClass(name)));
    }
    return this.classes.get(name);
  }
  rect(x, y, width, height) { return Native.struct([['f64', 'f64'], ['f64', 'f64']], new Float64Array([x, y, width, height]).buffer); }
  setColor(window, asleep) {
    const colors = this.cls('NSColor').ptr;
    const color = asleep ? colors['colorWithCalibratedRed:green:blue:alpha:'](1.0, 0.584, 0.0, 1.0)
      : colors['colorWithCalibratedRed:green:blue:alpha:'](1.0, 0.231, 0.188, 1.0);
    window.void['setBackgroundColor:'](color);
  }
  setEdges(edges, sleeping = []) {
    const screen = Native.objc(this.cls('NSScreen').ptr.mainScreen());
    const [x, y, width, height] = new Float64Array(screen.frame.returns([['f64', 'f64'], ['f64', 'f64']])());
    const layout = JSON.stringify([edges, x, y, width, height]);
    if (layout === this.layout) {
      for (const [index, edge] of edges.entries()) {
        if (sleeping.includes(edge) !== this.sleeping.includes(edge)) this.setColor(this.windows[index], sleeping.includes(edge));
      }
      this.sleeping = sleeping;
      return;
    }
    this.sleeping = sleeping;
    this.layout = layout;
    this.options.dwell.cancel();
    this.views.clear();
    for (const window of this.windows) { window.void.close(); window.void.release(); }
    this.windows = [];
    if (!edges.length) return;
    this.monitor = {x, y, width, height};
    this.pointer = new Float64Array(this.cls('NSEvent').mouseLocation.returns(['f64', 'f64'])());
    for (const edge of edges) {
      const vertical = edge === 'left' || edge === 'right', w = vertical ? 6 : width, h = vertical ? height : 6;
      const window = Native.objc(Native.objc(this.cls('NSWindow').ptr.alloc()).ptr['initWithContentRect:styleMask:backing:defer:'](
        this.rect(edge === 'right' ? x + width - 6 : x, edge === 'top' ? y + height - 6 : y, w, h), 0n, 2n, false));
      window.void['setReleasedWhenClosed:'](false); window.void['setLevel:'](25n); window.void['setCollectionBehavior:'](257n);
      this.setColor(window, sleeping.includes(edge));
      const pointer = Native.objc(this.viewClass.ptr.alloc()).ptr['initWithFrame:'](this.rect(0, 0, w, h));
      this.installView(window, pointer, edge, w, h, edge === 'right' ? x + width - 6 : x, edge === 'top' ? y + height - 6 : y);
      this.windows.push(window); window.void['orderFrontRegardless']();
    }
  }
  installView(window, pointer, edge, width, height, x, y) {
    const view = Native.objc(pointer);
    this.views.set(String(Native.address(pointer)), {edge, x, y, blocked: this.pointer[0] >= x && this.pointer[0] < x + width && this.pointer[1] >= y && this.pointer[1] < y + height});
    window.void['setContentView:'](pointer);
    const tracking = Native.objc(Native.objc(this.cls('NSTrackingArea').ptr.alloc()).ptr['initWithRect:options:owner:userInfo:'](
      this.rect(0, 0, width, height), 641n, pointer, null));
    view.void['addTrackingArea:'](tracking.ptr.self()); tracking.void.release(); view.void.release();
  }
  close() { this.setEdges([]); }
}
