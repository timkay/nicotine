import {File} from '../../nicotine/file.js';
import {pickerDocument} from '../document.js';
import {toolbarDocument} from '../../nicotine/toolbar/document.js';
import {menuDocument} from '../../nicotine/menu.js';
import {themeDocument} from '../../nicotine/theme/webview/document.js';

export function launcherScripts() {
  return File.fromModule(import.meta, './download-view.js').text() + '\n' +
    File.fromModule(import.meta, './build-view.js').text();
}

export function launcherTabDocument(theme) {
  let html = pickerDocument('Launcher', false, launcherScripts(), true);
  // The host owns window settings and Quit. Keep the launcher's catalog actions.
  html = html.replace(/<button id="top"[\s\S]*?<\/nav>/, '</nav>')
    .replace('<nav id="menu"', '<nav data-nicotine-theme-menu="false" id="menu"')
    .replace('<html lang="en">', '<html lang="en" data-launcher-tab>');
  html = menuDocument(themeDocument(html, theme), 'Dock');
  return toolbarDocument(html).replace('</body>', '<script>window.nicotineToolbar.setDocked(true)</script></body>');
}
