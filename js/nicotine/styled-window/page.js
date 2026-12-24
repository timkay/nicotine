(() => {
  const post = message => {
    const text = 'nicotine-window:' + JSON.stringify(message);
    if (window.webkit?.messageHandlers?.windowAction) window.webkit.messageHandlers.windowAction.postMessage(text);
    else window.chrome?.webview?.postMessage(text);
  };
  const controls = 'button, input, textarea, select, a, [role="button"], [data-window-client]';
  // Thin edge strips leave app controls usable; larger corners ease diagonal resizing.
  const style = document.createElement('style');
  style.textContent = `
    .nicotine-resize-edge { position: fixed; z-index: 2147483647; touch-action: none; }
    .nicotine-resize-edge[data-window-resize="n"] { top: 0; left: 12px; right: 12px; height: 5px; cursor: ns-resize; }
    .nicotine-resize-edge[data-window-resize="s"] { bottom: 0; left: 12px; right: 12px; height: 5px; cursor: ns-resize; }
    .nicotine-resize-edge[data-window-resize="w"] { left: 0; top: 12px; bottom: 12px; width: 5px; cursor: ew-resize; }
    .nicotine-resize-edge[data-window-resize="e"] { right: 0; top: 12px; bottom: 12px; width: 5px; cursor: ew-resize; }
    .nicotine-resize-edge[data-window-resize="nw"] { top: 0; left: 0; width: 12px; height: 12px; cursor: nwse-resize; }
    .nicotine-resize-edge[data-window-resize="ne"] { top: 0; right: 0; width: 12px; height: 12px; cursor: nesw-resize; }
    .nicotine-resize-edge[data-window-resize="sw"] { bottom: 0; left: 0; width: 12px; height: 12px; cursor: nesw-resize; }
    .nicotine-resize-edge[data-window-resize="se"] { bottom: 0; right: 0; width: 12px; height: 12px; cursor: nwse-resize; }
    .nicotine-docked .nicotine-resize-edge, body:has(dialog[open]) .nicotine-resize-edge { display: none; }
  `;
  document.head.append(style);
  for (const edge of window.nicotineNativeResizeEdges ? [] : ['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se']) {
    const area = document.createElement('div');
    area.className = 'nicotine-resize-edge';
    area.dataset.windowResize = edge;
    area.setAttribute('aria-hidden', 'true');
    document.body.append(area);
  }
  let lastRegions = '', scheduled = false;
  function report() {
    scheduled = false;
    // Hidden/unrealized WebViews have no client area to describe yet.
    // The normal resize observer reports regions when the window is mapped.
    if (innerWidth <= 0 || innerHeight <= 0) return;
    const regions = [];
    function add(element, kind) {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      if (!box.width || !box.height || style.visibility === 'hidden' || style.pointerEvents === 'none') return;
      regions.push({kind, x: box.x, y: box.y, width: box.width, height: box.height});
    }
    const modal = document.querySelector('dialog[open]');
    // Interactive descendants take precedence over a surrounding drag region.
    for (const element of modal ? [] : document.querySelectorAll('[data-window-drag]')) {
      for (const child of element.querySelectorAll(controls)) add(child, 'client');
    }
    for (const element of modal ? [] : document.querySelectorAll('[data-window-resize]'))
      add(element, 'resize-' + (element.dataset.windowResize || 'se'));
    for (const element of modal ? [] : document.querySelectorAll('[data-window-drag]')) add(element, 'drag');
    const geometry = {regions, viewport: {width: innerWidth, height: innerHeight}};
    const serialized = JSON.stringify(geometry);
    if (serialized !== lastRegions) { lastRegions = serialized; post(geometry); }
  }
  function schedule() { if (!scheduled) { scheduled = true; requestAnimationFrame(report); } }
  const observer = new ResizeObserver(schedule);
  observer.observe(document.body);
  for (const element of document.querySelectorAll('[data-window-drag], [data-window-resize]')) observer.observe(element);
  new MutationObserver(schedule).observe(document.body, {subtree: true, childList: true, attributes: true});
  window.addEventListener('resize', schedule);
  document.addEventListener('scroll', schedule, true);
  schedule();

  // Adapters with native region handling consume the original press before
  // WebView dispatch. Other adapters use their existing drag/size primitives.
  document.addEventListener('mousedown', event => {
    if (event.button || !event.target.closest('[data-window-drag]') || event.target.closest(controls)) return;
    event.preventDefault();
    post({action: 'drag', x: event.screenX, y: event.screenY});
  });
  let resizing;
  document.addEventListener('pointerdown', event => {
    const grip = event.target.closest('[data-window-resize]');
    if (!grip || event.button) return;
    event.preventDefault();
    if (window.chrome?.webview) { post({action: 'begin-resize', edge: grip.dataset.windowResize || 'se'}); return; }
    resizing = {x: event.screenX, y: event.screenY, width: innerWidth, height: innerHeight};
    grip.setPointerCapture(event.pointerId);
  });
  function resize(event) {
    post({action: 'resize', width: Math.max(1, Math.min(8192, Math.round(resizing.width + event.screenX - resizing.x))),
      height: Math.max(1, Math.min(8192, Math.round(resizing.height + event.screenY - resizing.y)))});
  }
  document.addEventListener('pointermove', event => { if (resizing && !(event.buttons & 1)) resizing = null; else if (resizing) resize(event); });
  document.addEventListener('pointerup', event => { if (resizing) { resize(event); resizing = null; } });
  document.addEventListener('lostpointercapture', () => { resizing = null; }, true);
  document.addEventListener('pointercancel', () => { resizing = null; }, true);
  window.addEventListener('blur', () => { resizing = null; });
  document.addEventListener('keydown', event => {
    if (!event.target.closest('[data-window-resize]') || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const step = event.shiftKey ? 20 : 5;
    post({action: 'resize', width: innerWidth + (event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0),
      height: innerHeight + (event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0)});
  });
})();
