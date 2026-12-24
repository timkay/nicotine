import {File} from '../file.js';

// Apps declare their toolbar and supply ordinary controls with their own handlers.
// The framework owns presentation; it never copies or reimplements app actions.
export function toolbarDocument(html) {
  if (html === null || !html.includes('data-nicotine-toolbar')) return html;
  return html.replace('</head>', () => '<style>' + File.fromModule(import.meta, './style.css').text() + '</style></head>')
    .replace(/<\/body\s*>/i, () => '<script data-platform="' + nicotine.platform + '">' + File.fromModule(import.meta, './page.js').text() + '</script></body>');
}
