import { File } from '../../file.js';

export function updateDocument(html) {
  if (html === null || !nicotine.packaged) return html;
  const companion = ['linux', 'windows', 'macos'].includes(nicotine.platform);
  const script = '<script type="module">window.nicotineUpdatesInSettings=' + companion + ';\n' +
    File.fromModule(import.meta, './page.js').text() + '</script>';
  return /<\/body\s*>/i.test(html) ? html.replace(/<\/body\s*>/i, () => script + '</body>') : html + script;
}
