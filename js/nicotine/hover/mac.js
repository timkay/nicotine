// AppKit tracks inactive windows; WebKit deliberately suppresses their page hover.
// Forward hover only. Clicks and active-window input stay on the native path.
export function inactiveMacHover({app, web, window, application, object, cls, rectangle, subclass}) {
  let inside = false;
  const pointType = ['f64', 'f64'];
  function forward(event, leaving) {
    if (application.u8.isActive() && window.u8.isKeyWindow()) {
      if (inside) { app.evaluate('window.nicotineInactiveHover?.(null)'); inside = false; }
      return;
    }
    app.styledWindow?.native?.hover(event, leaving);
    const location = object(event).locationInWindow.returns(pointType)();
    const content = object(window.ptr.contentView());
    const hit = content.ptr['hitTest:'](Native.struct(pointType, location));
    if (!leaving && !Native.isNull(hit) && object(hit).u8['isDescendantOf:'](web.handle)) {
      const point = new Float64Array(web['convertPoint:fromView:'].returns(pointType)(Native.struct(pointType, location), null));
      const bounds = new Float64Array(web.bounds.returns([pointType, pointType])());
      const y = web.u8.isFlipped() ? point[1] : bounds[3] - point[1];
      app.evaluate('window.nicotineInactiveHover?.(' + JSON.stringify({x:point[0], y, width:bounds[2], height:bounds[3]}) + ')');
      inside = true;
    } else if (inside) {
      app.evaluate('window.nicotineInactiveHover?.(null)'); inside = false;
    }
  }
  const ownerClass = subclass('NSObject', 'NicotineInactiveHover',
    ['mouseEntered:', 'mouseMoved:', 'mouseExited:'].map(selector =>
      [selector, 'void', [null], 'v@:@', (_self, _selector, event) => forward(event, selector === 'mouseExited:')]));
  const owner = object(ownerClass.ptr.new());
  const area = object(object(cls('NSTrackingArea').ptr.alloc())
    .ptr['initWithRect:options:owner:userInfo:'](rectangle(0, 0, 0, 0), 643n, owner.handle, null));
  web.void['addTrackingArea:'](area.handle); // ActiveAlways, VisibleRect, enter/exit/move.
  window.void['setAcceptsMouseMovedEvents:'](true);
  return {close() {
    web.void['removeTrackingArea:'](area.handle);
    area.void.release(); owner.void.release();
  }};
}
