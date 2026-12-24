import { File } from '../../file.js';
import { settingsMenuDocument } from '../../settings/menu.js';
import { validateTheme, themeColors } from '../model.js';

export function themeDocument(html, value, settings = null) {
  if (html === null) return null;
  const css = '<style data-nicotine-theme>' + File.fromModule(import.meta, './style.css').text() + '</style>';
  const initialTheme = validateTheme(value);
  const initial = '<script>(()=>{const root=document.documentElement;const dark=matchMedia("(prefers-color-scheme: dark)").matches;'
    + 'const colors=dark?' + JSON.stringify(themeColors(initialTheme, true)) + ':' + JSON.stringify(themeColors(initialTheme, false)) + ';'
    + 'for(const [role,color] of Object.entries(colors))root.style.setProperty("--theme-"+role,color);'
    + 'root.style.colorScheme=' + (initialTheme.mode === 'system' ? '(dark?"dark":"light")' : JSON.stringify(initialTheme.mode === 'custom' ? 'light dark' : initialTheme.mode)) + ';'
    + 'root.dataset.nicotineTheme=' + JSON.stringify(initialTheme.mode) + ';})()</script>';
  const script = '<script type="module">' + File.fromModule(import.meta, '../model.js').text() + '\n'
    + File.fromModule(import.meta, './page.js').text() + '\nwindow.nicotineApplyTheme('
    + JSON.stringify(value).replaceAll('<', '\\u003c') + ',' + JSON.stringify(settings).replaceAll('<', '\\u003c') + ');</script>';
  html = /<\/head\s*>/i.test(html) ? html.replace(/<\/head\s*>/i, () => css + initial + '</head>') : css + initial + html;
  html = /<\/body\s*>/i.test(html) ? html.replace(/<\/body\s*>/i, () => script + '</body>') : html + script;
  return settingsMenuDocument(html);
}
