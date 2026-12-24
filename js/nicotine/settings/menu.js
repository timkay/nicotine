import { menuLabels } from '../menu-model.js';

// Settings belongs to every application menu, including apps with fixed artwork
// that intentionally do not load the framework's theme presentation.
function installSettingsMenu(labels) {
  const menu = document.querySelector('[data-native-menu]:not([data-nicotine-theme-menu="false"]), #menu:not([data-nicotine-theme-menu="false"])');
  if (!menu) return;
  let button = menu.querySelector('[data-nicotine-settings]');
  const existing = !!button;
  if (!button) button = document.createElement('button');
  button.type = 'button';
  button.textContent = labels.settings;
  button.dataset.nicotineSettings = '';
  button.dataset.action = 'settings';
  const about = menu.querySelector('[data-nicotine-about], [data-dialog="about"], #about, [data-action="about"]');
  const quit = menu.querySelector('#quit, [data-action="quit"], [data-action="quit-app"]');
  if (about) about.textContent = labels.about;
  // Moving existing elements preserves their handlers and app-specific labels.
  let log = menu.querySelector('[data-nicotine-log]');
  if (!log) {
    log = document.createElement('button');
    log.type = 'button';
    log.textContent = labels.log;
    log.dataset.nicotineLog = '';
    log.onclick = event => {
      event.stopPropagation();
      menu.hidden = true;
      document.querySelector('[data-native-menu-button], #menu-button, #mobile-menu')?.setAttribute('aria-expanded', 'false');
      const text = 'nicotine-log:open';
      if (window.webkit?.messageHandlers?.windowAction) window.webkit.messageHandlers.windowAction.postMessage(text);
      else window.chrome?.webview?.postMessage(text);
    };
  }
  for (const item of [log, button, about, quit]) {
    if (item && (!item.parentElement || item.parentElement === menu)) menu.append(item);
  }
  if (existing) return;
  button.onclick = event => {
    event.stopPropagation();
    menu.hidden = true;
    document.querySelector('[data-native-menu-button], #menu-button, #mobile-menu')?.setAttribute('aria-expanded', 'false');
    const text = 'nicotine-settings:open';
    if (window.webkit?.messageHandlers?.windowAction) window.webkit.messageHandlers.windowAction.postMessage(text);
    else window.chrome?.webview?.postMessage(text);
  };
}

export function settingsMenuDocument(html) {
  if (html === null || html.includes('<script data-nicotine-settings-menu>')) return html;
  const script = '<script data-nicotine-settings-menu>(' + installSettingsMenu.toString() + ')(' + JSON.stringify(menuLabels) + ');</script>';
  return /<\/body\s*>/i.test(html) ? html.replace(/<\/body\s*>/i, () => script + '</body>') : html + script;
}
