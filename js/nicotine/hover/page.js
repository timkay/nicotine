// Inactive Mac WebKit suppresses DOM mouse movement and CSS :hover. AppKit
// supplies coordinates without activating the window. Mirror the app's hover
// selectors and dispatch hover events only; never synthesize presses or clicks.
(() => {
  const attribute = 'data-nicotine-inactive-hover';
  let path = [], previous = null, dirty = true;
  function hoverRules(rules) {
    for (const rule of rules) {
      if (rule.selectorText?.includes(':hover') && !rule.selectorText.includes(attribute))
        rule.selectorText = rule.selectorText.replace(/:hover\b/g, ':is(:hover,[' + attribute + '])');
      if (rule.cssRules) hoverRules(rule.cssRules);
    }
  }
  function refreshStyles() {
    if (!dirty) return;
    dirty = false;
    for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
      // Cross-origin stylesheets are unreadable. Packaged app styles are local.
      try { hoverRules(sheet.cssRules); }
      catch (error) { if (error.name !== 'SecurityError') throw error; }
    }
  }
  new MutationObserver(() => { dirty = true; })
    .observe(document.head, {childList:true, subtree:true, characterData:true, attributes:true});
  function event(element, name, point, relatedTarget, bubbles) {
    const values = {bubbles, clientX:point?.x ?? 0, clientY:point?.y ?? 0, relatedTarget, buttons:0};
    element.dispatchEvent(name.startsWith('pointer')
      ? new PointerEvent(name, {...values, pointerId:1, pointerType:'mouse', isPrimary:true})
      : new MouseEvent(name, values));
  }
  window.nicotineInactiveHover = point => {
    if (!path.length) dirty = true;
    refreshStyles();
    if (point) point = {x:point.x * innerWidth / point.width, y:point.y * innerHeight / point.height};
    const target = point ? document.elementFromPoint(point.x, point.y) : null;
    const next = [];
    for (let element = target; element; element = element.parentElement) next.push(element);
    const old = path[0] || null;
    for (const element of path) if (!next.includes(element)) element.removeAttribute(attribute);
    for (const element of next) if (!path.includes(element)) element.setAttribute(attribute, '');
    if (old !== target) {
      if (old) for (const name of ['pointerout', 'mouseout']) event(old, name, point || previous, target, true);
      for (const element of path) if (!next.includes(element))
        for (const name of ['pointerleave', 'mouseleave']) event(element, name, point || previous, target, false);
      if (target) for (const name of ['pointerover', 'mouseover']) event(target, name, point, old, true);
      for (const element of [...next].reverse()) if (!path.includes(element))
        for (const name of ['pointerenter', 'mouseenter']) event(element, name, point, old, false);
    }
    path = next; previous = point;
    if (target) for (const name of ['pointermove', 'mousemove']) event(target, name, point, null, true);
  };
  window.addEventListener('focus', () => window.nicotineInactiveHover(null));
})();
