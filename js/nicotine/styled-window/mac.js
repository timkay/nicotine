// Keep first-click handling in the shared NSWindow. Styled regions use the
// actual NSEvent; ordinary content continues through AppKit/WKWebView.
export class MacStyledWindow {
  // stripHeight: regions come from a header strip of that height at the top.
  constructor(app, window, object, cls, rectangle, rectangleType, stripHeight = 0) {
    Object.assign(this, {app, window, object, cls, rectangle, rectangleType, stripHeight});
  }
  hover(handle, leaving) {
    const {app, window, object, cls, rectangleType} = this;
    let kind;
    if (!leaving) {
      const point = new Float64Array(object(handle).locationInWindow.returns(['f64','f64'])());
      const bounds = new Float64Array(object(window.ptr.contentView()).bounds.returns(rectangleType)());
      kind = app.styledWindow.hit(point[0], bounds[3] - point[1], bounds[2], this.stripHeight || bounds[3]);
    }
    if (kind?.startsWith('resize-')) {
      const edge = kind.slice(7);
      const cursor = edge.length > 1 ? 'crosshairCursor' : ['n','s'].includes(edge) ? 'resizeUpDownCursor' : 'resizeLeftRightCursor';
      object(cls('NSCursor').ptr[cursor]()).void.set();
      this.hoveringResize = true;
    } else if (this.hoveringResize) {
      object(cls('NSCursor').ptr.arrowCursor()).void.set();
      this.hoveringResize = false;
    }
  }
  event(handle) {
    const {app, window, object, cls, rectangle, rectangleType} = this;
    const event = object(handle), type = Number(event.i64.type());
    if (this.resizing) {
      if (type === 2) { this.resizing = null; return true; }
      // The mouse-up can be delivered elsewhere when the resized window moves.
      // Never treat a later click or a drag without the left button as a continuation.
      if (type === 1) this.resizing = null;
      else if (type === 6 && !(cls('NSEvent').u64.pressedMouseButtons() & 1n)) { this.resizing = null; return false; }
      else if (type !== 6) return false;
    }
    if (this.resizing) {
      const point = new Float64Array(cls('NSEvent').mouseLocation.returns(['f64', 'f64'])());
      const start = this.resizing, minimum = app.minimumWindowSize || [320, 240];
      const dx = point[0] - start.point[0], dy = point[1] - start.point[1];
      const width = Math.max(minimum[0], start.frame[2] + (start.edge.includes('w') ? -dx : start.edge.includes('e') ? dx : 0));
      const height = Math.max(minimum[1], start.frame[3] + (start.edge.includes('s') ? -dy : start.edge.includes('n') ? dy : 0));
      const x = start.frame[0] + (start.edge.includes('w') ? start.frame[2] - width : 0);
      const y = start.frame[1] + (start.edge.includes('s') ? start.frame[3] - height : 0);
      window.void['setFrame:display:'](rectangle(x, y, width, height), true);
      return true;
    }
    if (type !== 1) return false;
    const point = new Float64Array(event.locationInWindow.returns(['f64', 'f64'])());
    const bounds = new Float64Array(object(window.ptr.contentView()).bounds.returns(rectangleType)());
    const kind = app.styledWindow.hit(point[0], bounds[3] - point[1], bounds[2], this.stripHeight || bounds[3]);
    if (kind === 'drag' || kind?.startsWith('resize-')) app.evaluate?.('window.nicotineDismissMenus?.()');
    if (kind === 'drag') { window.void['performWindowDragWithEvent:'](handle); return true; }
    if (!kind?.startsWith('resize-')) return false;
    this.resizing = {edge: kind.slice(7), point: new Float64Array(cls('NSEvent').mouseLocation.returns(['f64', 'f64'])()),
      frame: new Float64Array(window.frame.returns(rectangleType)())};
    return true;
  }
}
