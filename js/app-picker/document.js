import {appHeader, appHeaderBarDocument} from '../nicotine/app-header/header.js';
import {File} from '../nicotine/file.js';

export function pickerDocument(title, styledWindow, extraScript = '', tab = false) {
  let html = File.fromModule(import.meta, './index.html').text()
    .replaceAll('Nicotine Launcher', title)
    .replace('<!-- launcher:header -->', () => styledWindow ? '<!-- nicotine:app-header -->' : tab ? '' : appHeader(title));
  if (styledWindow) html = appHeaderBarDocument(html, title, {windowControls:'full'});
  return html
    .replace('/* launcher:style */', () => File.fromModule(import.meta, './style.css').text())
    .replace('/* launcher:view */', () => (File.fromModule(import.meta, './view.js').text() + '\n' + extraScript).replace(/<\/script/gi, '<\\/script'));
}
