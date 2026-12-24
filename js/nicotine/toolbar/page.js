(() => {
  const toolbar = document.querySelector('[data-nicotine-toolbar]');
  if (!toolbar) return;
  if (document.currentScript?.dataset.platform === 'macos') toolbar.setAttribute('data-toolbar-macos', '');
  toolbar.setAttribute('role', 'toolbar');
  if (!toolbar.hasAttribute('aria-label')) toolbar.setAttribute('aria-label', 'Application toolbar');
  const menu = toolbar.querySelector('[data-native-menu-button]');
  if (menu) {
    // Keep an anchored popup with its trigger. Action groups keep their other controls.
    const parent = menu.parentElement;
    const slot = parent !== toolbar && parent.querySelector(':scope > [data-native-menu]') ? parent : menu;
    slot.setAttribute('data-toolbar-menu', '');
    const caption = toolbar.querySelector(':scope > [data-toolbar-dismiss], :scope > [data-nicotine-window-minimize], :scope > [data-nicotine-window-close]');
    toolbar.insertBefore(slot, caption);
  }
  let docked = false;
  window.nicotineToolbar = {
    setDocked(value) {
      docked = value;
      document.documentElement.classList.toggle('nicotine-docked', value);
    }
  };
  // Use the existing native menu. Do not expose the HTML backing menu, which
  // the titlebar bridge intentionally keeps hidden after native installation.
  menu?.addEventListener('click', event => {
    if (!docked || !window.nicotineTitlebar) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const bounds = menu.getBoundingClientRect();
    const rect = ['x', 'y', 'width', 'height'].map(key => Math.round(bounds[key]));
    const text = 'nicotine-toolbar:menu:' + JSON.stringify(rect);
    if (window.webkit?.messageHandlers?.windowAction) window.webkit.messageHandlers.windowAction.postMessage(text);
    else window.chrome?.webview?.postMessage(text);
  }, true);
})();
