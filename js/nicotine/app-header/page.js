// Standard app identity headers also act as native window drag surfaces.
(() => {
  document.addEventListener('click', event => {
    const button = event.target.closest('[data-nicotine-window-close],[data-nicotine-window-minimize],[data-nicotine-window-maximize]');
    if (!button) return;
    const action = button.hasAttribute('data-nicotine-window-close') ? 'close' :
      button.hasAttribute('data-nicotine-window-minimize') ? 'minimize' : 'maximize';
    const message = 'nicotine-window:' + action;
    if (window.chrome?.webview) window.chrome.webview.postMessage(message);
    else window.webkit?.messageHandlers?.windowAction?.postMessage(message);
  });
  document.addEventListener('mousedown', event => {
    if (event.button !== 0 || !event.target.closest('.nicotine-app-bar,.nicotine-app-header') ||
        event.target.closest('button,a,input,select,textarea,[data-window-client]') ||
        document.querySelector('dialog[open],.nicotine-resize-edge')) return;
    const message = 'nicotine-header:' + JSON.stringify({x: event.screenX, y: event.screenY});
    if (window.chrome?.webview) window.chrome.webview.postMessage(message);
    else if (window.webkit?.messageHandlers?.windowAction) window.webkit.messageHandlers.windowAction.postMessage(message);
    else return;
    event.preventDefault();
  });
})();
