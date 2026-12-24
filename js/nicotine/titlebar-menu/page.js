// Only injected into trusted local documents in titled Linux/Windows windows.
// The app's existing buttons still own actions, checked state, and availability.
(() => {
  const nativeClose = document.currentScript?.hasAttribute('data-native-close') === true;
  const nativePopup = document.currentScript?.hasAttribute('data-native-popup') === true;
  function start() {
    const menu = document.querySelector('[data-native-menu]');
    if (!menu) return;
    const toggle = document.querySelector('[data-native-menu-button]');
    // Use action identifiers, not display labels. Titleless windows and other
    // OSes retain Quit; a titled Windows window already has native Close.
    const redundant = element => nativeClose &&
      ['quit', 'quit-app', 'close-window', 'run-in-background', 'keep-running'].includes(element.getAttribute('data-action') || element.id);
    let targets = [], previous = '';
    const keepOpen = element => element.getAttribute('role') === 'menuitemcheckbox';
    function publish() {
      targets = [...menu.querySelectorAll('button, hr')];
      const entries = targets.map((element, index) => ({
        index, separator: element.tagName === 'HR',
        label: element.textContent.trim(),
        command: element.getAttribute('data-action') || element.id,
        attention: element.dataset.updateAttention || '',
        enabled: !element.disabled && element.getAttribute('aria-disabled') !== 'true',
        keepOpen: keepOpen(element),
        visible: !redundant(element) && !element.hidden && element.style.display !== 'none',
        checked: element.getAttribute('role') === 'menuitemcheckbox'
          ? element.getAttribute('aria-checked') === 'true' : null
      }));
      const text = 'nicotine-titlebar:' + JSON.stringify(entries);
      if (text === previous) return;
      previous = text;
      if (window.chrome?.webview) window.chrome.webview.postMessage(text);
      else if (window.webkit?.messageHandlers?.windowAction) window.webkit.messageHandlers.windowAction.postMessage(text);
      else console.info(text);
    }
    window.nicotineTitlebar = {
      attached(hideToggle = true) {
        for (const element of targets) if (redundant(element)) element.hidden = true;
        if (toggle && hideToggle) toggle.style.display = 'none';
        menu.hidden = true;
      },
      activate(index) {
        const element = targets[index];
        if (!element || redundant(element) || element.tagName !== 'BUTTON' || element.disabled || element.hidden || element.style.display === 'none' || element.getAttribute('aria-disabled') === 'true') return;
        element.click();
        if (!keepOpen(element)) {
          menu.hidden = true;
          if (toggle) toggle.setAttribute('aria-expanded', 'false');
        }
      }
    };
    if (nativePopup && toggle) toggle.addEventListener('click', event => {
      event.preventDefault(); event.stopImmediatePropagation();
      const bounds = toggle.getBoundingClientRect();
      const rect = ['x', 'y', 'width', 'height'].map(key => Math.round(bounds[key]));
      window.webkit?.messageHandlers?.windowAction?.postMessage('nicotine-toolbar:menu:' + JSON.stringify(rect));
    }, true);
    new MutationObserver(publish).observe(menu, {subtree: true, childList: true, characterData: true,
      attributes: true, attributeFilter: ['disabled', 'hidden', 'style', 'aria-checked', 'aria-disabled', 'data-update-attention']});
    publish();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, {once: true});
  else start();
})();
