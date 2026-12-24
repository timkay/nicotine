import {menuMessage} from './document.js';

// The shared page bridge owns actions and labels. AppKit owns popup drawing,
// keyboard navigation, focus and dismissal, including across docked processes.
export function macDocumentMenu(app, {object, cls, text, sel, delegate, content, window, rectangle, rectangleType, subclass}) {
  let menu = null, entries = [], lastRect = null, reopen = false;
  let structure = null;
  const rows = new Map();
  let applicationMenuItem = null, presentingPopup = false;
  let titlebarButton = null, updateDot = null;
  const amber = () => object(cls('NSColor').ptr['colorWithSRGBRed:green:blue:alpha:'](0.8470588235, 0.5411764706, 0.0, 1.0));
  function markUpdate(item) {
    const size = Native.struct(['f64','f64'], new Float64Array([14,14]).buffer);
    const image = object(object(cls('NSImage').ptr.alloc()).ptr['initWithSize:'](size));
    image.void.lockFocus();
    try {
      amber().void.setFill();
      object(cls('NSBezierPath').ptr['bezierPathWithOvalInRect:'](rectangle(4,4,6,6))).void.fill();
    } finally { image.void.unlockFocus(); }
    item.void['setOffStateImage:'](image.handle);
    image.void.release();
  }
  if (app.decorated) {
    const buttonClass = subclass('NSButton', 'NicotineTitlebarMenuButton', [
      ['acceptsFirstMouse:', 'i32', [null], 'B@:@', () => 1]
    ]);
    titlebarButton = object(buttonClass.ptr['buttonWithImage:target:action:'](
      cls('NSImage').ptr['imageWithSystemSymbolName:accessibilityDescription:'](text('line.3.horizontal'), text('Application menu')),
      delegate.handle, sel('showDocumentMenu:')));
    titlebarButton.void['setFrame:'](rectangle(0, 0, 32, 24));
    titlebarButton.void['setBordered:'](false);
    // A layer does not participate in hit testing, so the whole menu button
    // continues to accept the first click when the app is inactive.
    titlebarButton.void['setWantsLayer:'](true);
    updateDot = object(cls('CALayer').ptr.layer());
    updateDot.void['setFrame:'](rectangle(23.0, 15.0, 6.0, 6.0));
    updateDot.void['setCornerRadius:'](3.0);
    updateDot.void['setBackgroundColor:'](amber().ptr.CGColor());
    updateDot.void['setHidden:'](true);
    object(titlebarButton.ptr.layer()).void['addSublayer:'](updateDot.handle);
    titlebarButton.void['setToolTip:'](text('Application menu'));
    titlebarButton.void['setAccessibilityLabel:'](text('Application menu'));
    const accessory = object(cls('NSTitlebarAccessoryViewController').ptr.new());
    accessory.void['setView:'](titlebarButton.handle);
    accessory.void['setLayoutAttribute:'](1n); // left, beside the traffic lights
    window.void['addTitlebarAccessoryViewController:'](accessory.handle);
    accessory.void.release();
  }
  const popup = rect => {
    if (!menu) return;
    lastRect = rect || null;
    const anchor = !rect && titlebarButton ? titlebarButton : content;
    const bounds = new Float64Array(anchor.bounds.returns(rectangleType)());
    const position = rect ? [rect[0], bounds[3] - rect[1] - rect[3]] : [0, 0];
    const point = Native.struct(['f64', 'f64'], new Float64Array(position).buffer);
    presentingPopup = true;
    try { menu.u8['popUpMenuPositioningItem:atLocation:inView:'](null, point, anchor.handle); }
    finally { presentingPopup = false; }
  };
  app.showDockMenu = popup;
  return {
    bindApplicationMenu(item) {
      applicationMenuItem = item;
      if (menu) item.void['setSubmenu:'](menu.handle);
    },
    receive(message) {
      const next = menuMessage(message);
      if (next === null) return false;
      entries = next;
      if (titlebarButton) {
        const update = entries.find(entry => entry.attention);
        updateDot.void['setHidden:'](!update);
        titlebarButton.void['setToolTip:'](text(update ? update.label : 'Application menu'));
        titlebarButton.void['setAccessibilityLabel:'](text(update ? 'Application menu — ' + update.label : 'Application menu'));
      }
      // Keep the presented menu and its controls alive while WebKit publishes
      // the result of an action. Replacing NSMenu leaves the tracking menu with
      // stale checkbox state.
      const nextStructure = JSON.stringify(entries.map(entry => [entry.index, entry.separator, entry.checked !== null, !!entry.attention]));
      const rebuild = structure !== nextStructure;
      structure = nextStructure;
      if (!menu) menu = object(cls('NSMenu').ptr.new());
      if (rebuild) { menu.void.removeAllItems(); rows.clear(); }
      menu.void['setTitle:'](text(app.title));
      menu.void['setAutoenablesItems:'](false);
      for (const entry of entries) {
        if (entry.separator) {
          if (rebuild) menu.void['addItem:'](cls('NSMenuItem').ptr.separatorItem());
          continue;
        }
        let row = rows.get(entry.index);
        if (!row) {
          const item = object(object(cls('NSMenuItem').ptr.alloc()).ptr['initWithTitle:action:keyEquivalent:'](
            text(entry.label), sel('performDocumentMenu:'), text(entry.command === 'quit' || entry.command === 'quit-app' ? 'q' : '')));
          item.void['setTag:'](BigInt(entry.index));
          item.void['setTarget:'](delegate.handle);
          row = {item};
          if (entry.attention) markUpdate(item);
          if (entry.checked !== null) {
            // AppKit keeps a menu presented when a control in an item view is
            // clicked. An ordinary NSMenuItem action always dismisses tracking.
            const button = object(cls('NSButton').ptr['buttonWithTitle:target:action:'](
              text(entry.label), delegate.handle, sel('performDocumentMenu:')));
            button.void['setButtonType:'](3n); // NSSwitchButton
            button.void['setTag:'](BigInt(entry.index));
            button.void['setFrame:'](rectangle(12, 0, 250, 24));
            const view = object(object(cls('NSView').ptr.alloc()).ptr['initWithFrame:'](rectangle(0, 0, 274, 24)));
            view.void['addSubview:'](button.handle);
            item.void['setView:'](view.handle);
            view.void.release();
            row.button = button;
          }
          menu.void['addItem:'](item.handle);
          item.void.release();
          rows.set(entry.index, row);
        }
        row.item.void['setTitle:'](text(entry.label));
        row.item.void['setEnabled:'](entry.enabled);
        if (row.button) {
          row.button.void['setTitle:'](text(entry.label));
          row.button.void['setEnabled:'](entry.enabled);
          row.button.void['setState:'](entry.checked ? 1n : 0n);
        }
      }
      if (applicationMenuItem) applicationMenuItem.void['setSubmenu:'](menu.handle);
      app.evaluate('window.nicotineTitlebar?.attached(' + !!titlebarButton + ');');
      return true;
    },
    activate(index) {
      const entry = entries.find(entry => entry.index === index);
      if (!entry || !entry.enabled) return;
      app.evaluate('window.nicotineTitlebar?.activate(' + index + ');');
      reopen = presentingPopup && entry.keepOpen && entry.checked === null;
    },
    poll() {
      if (!reopen) return;
      reopen = false;
      popup(lastRect);
    },
    close() { reopen = false; if (menu) menu.void.release(); menu = null; delete app.showDockMenu; }
  };
}
