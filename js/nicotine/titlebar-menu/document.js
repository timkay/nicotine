import { File } from '../file.js';

export function titlebarDocument(html, enabled, separateQuitAction = false, nativePopup = false) {
  if (!enabled || html === null || !['linux', 'windows', 'macos'].includes(nicotine.platform)) return html;
  const script = '<script' + (nativePopup || nicotine.platform === 'macos' ? ' data-native-popup' : '') + (nicotine.platform === 'windows' && !separateQuitAction ? ' data-native-close' : '') + '>' + File.fromModule(import.meta, './page.js').text() + '</script>';
  return /<\/body\s*>/i.test(html) ? html.replace(/<\/body\s*>/i, () => script + '</body>') : html + script;
}

export function menuMessage(text) {
  if (!text.startsWith('nicotine-titlebar:')) return null;
  const entries = JSON.parse(text.slice(18));
  if (!Array.isArray(entries) || entries.length > 64) throw Error('Invalid titlebar menu');
  for (const item of entries) {
    if (!Number.isInteger(item.index) || item.index < 0 || item.index >= 64 || typeof item.label !== 'string' || item.label.length > 256 ||
        ![null, true, false].includes(item.checked) || typeof item.enabled !== 'boolean' || typeof item.visible !== 'boolean' || typeof item.separator !== 'boolean') {
      throw Error('Invalid titlebar menu item');
    }
  }
  return entries.filter(item => item.visible);
}
