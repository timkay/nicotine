export const DEFAULT_CATALOG = 'https://nicotine.thingcontrol.com/catalog.json';
export const MAX_CATALOG = 2 * 1024 * 1024;
export const MAX_DOWNLOAD = 16 * 1024 * 1024;

// Settings is opened from app menus; Launcher must not offer to launch itself.
export function listedApp(app) {
  return typeof app?.id === 'string' && !!app.id &&
    !['launcher', 'com.thingcontrol.settings', 'com.thingcontrol.theme', 'com.thingcontrol.launcher'].includes(app.id);
}

export function catalogURL(value) {
  if (typeof value !== 'string' || value.length > 4096 || /[\s\0<>]/.test(value) ||
      !/^https:\/\/[^/]+\/|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(value)) throw Error('Use an HTTPS catalog URL');
  return value;
}

export function readCatalog(text, limit) {
  if (typeof text !== 'string' || text.length > limit) throw Error('Catalog is too large');
  const catalog = JSON.parse(text);
  if (catalog?.format !== 1 || !Array.isArray(catalog.apps) || catalog.apps.length > 500) throw Error('Invalid app catalog');
  return catalog.apps;
}

export function selectCatalogApps(entries, platform) {
  const seen = new Set();
  return entries.filter(app => {
    if (!listedApp(app)) return false;
    if (seen.has(app.id) || typeof app.title !== 'string' ||
        typeof app.url !== 'string' || typeof app.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(app.sha256) ||
        !Number.isSafeInteger(app.bytes) || app.bytes < 56 || app.bytes > MAX_DOWNLOAD ||
        !Array.isArray(app.platforms) || !app.platforms.includes(platform)) return false;
    seen.add(app.id);
    return true;
  }).map(app => ({id:app.id, title:app.title, version:String(app.version || ''), description:String(app.description || ''),
    url:app.url, ...(typeof app.source_url === 'string' ? {sourceURL:app.source_url} : {}),
    sha256:app.sha256, bytes:app.bytes,
    ...(platform === 'android' ? {android:app.android || {}} : {}),
    icon:typeof app.icon === 'string' && app.icon.startsWith('data:image/png;base64,') ? app.icon : ''}));
}

export function catalogApps(text, platform) {
  return selectCatalogApps(readCatalog(text, MAX_CATALOG), platform);
}
