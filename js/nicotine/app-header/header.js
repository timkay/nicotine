import { File } from '../file.js';
import { appVersion } from '../app-version.js';
import { runtimeVersion } from '../runtime-version.js';
import { base64 } from '../../base64.js';

const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;');

export function macWindowControls(html) {
  return html?.match(/<header\b[^>]*\bdata-macos-window-controls="(close|full)"/)?.[1] || null;
}

// A standard app identity: icon and name, then engine and app versions.
export function appHeader(name) {
  return `<div class="nicotine-app-header" style="user-select:none;-webkit-user-select:none;cursor:move"><div style="display:flex;align-items:center;gap:8px;font-size:21px;font-weight:700"><img alt="" width="28" height="28" src="data:image/png;base64,${base64(File.icon())}">${escape(name)}</div><div class="nicotine-app-versions" style="margin-top:4px;font-size:12px;font-weight:400;color:var(--muted)">Nicotine v${escape(runtimeVersion)} · App v${escape(appVersion())}</div></div>`;
}

export function appHeaderDocument(html) {
  if (html === null || !html.includes('nicotine-app-header')) return html;
  const style = '<style>' + File.fromModule(import.meta, './style.css').text() + '</style>';
  html = html.replace('</head>', () => style + '</head>');
  const script = '<script>' + File.fromModule(import.meta, './page.js').text() + '</script>';
  return html.replace(/<\/body\s*>/i, () => script + '</body>');
}

export function receiveAppHeaderDrag(app, text) {
  if (!text.startsWith('nicotine-header:')) return false;
  const {x, y} = JSON.parse(text.slice(16));
  if (![x, y].every(value => Number.isFinite(value) && Math.abs(value) <= 100000))
    throw Error('Invalid header drag position');
  if (!app.dockGuest?.host) app.beginDrag?.(x, y);
  return true;
}

// The entire bar is shared; applications supply only their action controls.
export function appHeaderBarDocument(html, name, {windowControls = false} = {}) {
  return html.replace(/<header[^>]*>([\s\S]*?)<\/header>/, (header, contents) => {
    const marker = /<!-- nicotine:app-header -->(?:[\s\S]*?<!-- \/nicotine:app-header -->)?/;
    if (!marker.test(contents)) return header;
    const [before, after] = contents.split(marker);
    const full = windowControls === 'full' ? '<button type="button" data-window-client data-nicotine-window-minimize aria-label="Minimize">−</button><button type="button" data-window-client data-nicotine-window-maximize aria-label="Maximize or restore">□</button>' : '';
    const close = windowControls ? '<button type="button" data-window-client data-nicotine-window-close aria-label="Close">×</button>' : '';
    const nativeMac = windowControls && nicotine.platform === 'macos';
    const macControls = nativeMac ? (windowControls === 'full' ? 'full' : 'close') : '';
    const macSpace = nativeMac ? '<span class="nicotine-mac-controls-space" data-window-client aria-hidden="true"></span>' : '';
    return `<header data-nicotine-toolbar${windowControls ? ' data-window-drag' : ''}${nativeMac ? ` data-macos-window-controls="${macControls}"` : ''} class="nicotine-app-bar">${macSpace}${before}${appHeader(name)}${after}${full}${close}</header>`;
  });
}
