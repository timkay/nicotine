import { compareVersions } from '../version.js';
import { httpsAddress } from '../app-links.js';

export const CATALOG = 'https://nicotine.thingcontrol.com/catalog.json';
export const UPDATE_ROOT = 'https://nicotine.thingcontrol.com/updates/';
export function validUpdateIdentifier(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(value);
}
export function updateCatalog(metadata) {
  if (metadata?.update_catalog === false) return null;
  const identifier = metadata?.identifier;
  if (identifier && !validUpdateIdentifier(identifier)) throw Error('Invalid update identity');
  const url = metadata?.update_catalog ?? (identifier ? UPDATE_ROOT + identifier + '.json' : CATALOG);
  httpsAddress(url);
  return url;
}

// Per-app manifests live in /updates/, while their release URLs are rooted at
// the same website location as the full catalog. Custom catalogs keep their
// existing relative-URL behavior.
export function distributionBase(url) {
  if (url.startsWith(UPDATE_ROOT) && /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}\.json$/.test(url.slice(UPDATE_ROOT.length)))
    return 'https://nicotine.thingcontrol.com/';
  return httpsAddress(url).base;
}

export const MAX_BUNDLE = 16 * 1048576;
export const CHECK_INTERVAL = 15 * 60 * 1000;
export function checkInterval(frequency) {
  if (frequency === 'daily') return 24 * 60 * 60 * 1000;
  if (frequency === 'weekly') return 7 * 24 * 60 * 60 * 1000;
  return CHECK_INTERVAL;
}
export const MAX_FULL_APP = 128 * 1048576;

export function parseCatalog(text) {
  if (typeof text !== 'string' || text.length > 2 * 1048576) throw Error('Invalid update catalog');
  const catalog = JSON.parse(text);
  if (catalog?.format !== 1 || !Array.isArray(catalog.apps) || catalog.apps.length > 500)
    throw Error('Invalid update catalog');
  return catalog;
}

export function requireCatalogApp(text, identifier) {
  const catalog = parseCatalog(text);
  const matches = catalog.apps.filter(app => app?.id === identifier);
  if (matches.length !== 1) throw Error(matches.length ? 'Duplicate app identity in update catalog' : 'This app is not in the update catalog');
  return matches[0];
}

// Open only the store listing for the installed package.
export function validStoreURL(channel, url, packageName = '') {
  if (channel === 'google-play')
    return /^[a-zA-Z0-9._]+$/.test(packageName) && url === 'https://play.google.com/store/apps/details?id=' + packageName;
  if (channel === 'apple-app-store')
    return /^https:\/\/apps\.apple\.com\/(?:[a-z]{2}\/)?app\/(?:[a-zA-Z0-9-]+\/)?id[0-9]+$/.test(url || '');
  if (channel === 'microsoft-store') return /^https:\/\/apps\.microsoft\.com\/detail\/[A-Za-z0-9]+$/.test(url || '');
  return false;
}
export function storeStatus(app, channel, currentVersion, packageName = '') {
  // Never infer Play availability from APK downloads or testing tracks.
  const item = app.store_updates?.[channel];
  if (!item || item.track !== 'production' || item.rollout !== 'complete') return {known:false, release:null};
  if (channel === 'google-play' && (!item.verified_at || !validStoreURL(channel, item.url, packageName)))
    return {known:false, release:null};
  return storeRelease(channel, currentVersion, packageName, item.version, item.url);
}
function storeRelease(channel, currentVersion, packageName, version, url) {
  if (!validStoreURL(channel, url, packageName) || !/^\d+(\.\d+)+$/.test(version || ''))
    throw Error('Invalid store update metadata');
  return {known:true, release:compareVersions(version, currentVersion) === 1 ?
    {kind:'store', channel, version, url, packageName} : null};
}

// A direct Android install can download a matching website APK. Android's
// installer still verifies the package signature before installing it.
export function androidWebsiteStatus(app, metadata, packageName, catalogURL = CATALOG) {
  const certificate = metadata.android?.website_certificate_sha256;
  const websitePackage = metadata.android?.website_package || metadata.android?.package;
  if (websitePackage !== packageName || !/^[a-f0-9]{64}$/.test(certificate || ''))
    return {known:false, release:null};
  let item;
  for (const download of app.downloads ?? []) {
    if (download?.platform !== 'android' || download.identifier !== packageName ||
        download.certificate_sha256 !== certificate) continue;
    if (typeof download.version !== 'string' || !/^\d+(?:\.\d+)+$/.test(download.version))
      throw Error('Invalid Android website release');
    if (!item || compareVersions(download.version, item.version) === 1) item = download;
  }
  if (!item) return {known:false, release:null};
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(app.slug || '') ||
      !/^[a-f0-9]{64}$/.test(item.sha256 || '') ||
      !Number.isSafeInteger(item.bytes) || item.bytes <= 0 ||
      !/^downloads\/[a-z0-9-]+\/[a-z0-9.-]+\.apk$/.test(item.url || ''))
    throw Error('Invalid Android website release');
  const release = {kind:'website',channel:'android-direct',packageName,
    version:item.version,url:distributionBase(catalogURL) + item.url};
  return {known:true,release:compareVersions(item.version, metadata.version) === 1 ? release : null};
}

export function validAndroidWebsiteURL(release, packageName, catalogURL) {
  if (release?.kind !== 'website' || release.channel !== 'android-direct' || release.packageName !== packageName) return false;
  const base = distributionBase(catalogURL);
  return typeof release.url === 'string' && release.url.startsWith(base) &&
    /^downloads\/[a-z0-9-]+\/[a-z0-9.-]+\.apk$/.test(release.url.slice(base.length));
}

// A direct macOS installation is updated using its complete signed PKG.  A
// catalog entry for another platform or an older app is never a candidate.
export function macPackageRelease(app, currentVersion, catalogURL = CATALOG, installedApp = '') {
  let item;
  for (const download of app?.downloads ?? []) {
    if (download?.platform === 'macos' && download.format === 'pkg' &&
        compareVersions(download.version, item?.version ?? currentVersion) === 1)
      item = download;
  }
  if (!item) return null;
  if (!/^[^/\\\x00-\x1f]+\.app$/.test(item.install_app || '') || item.install_app !== installedApp)
    throw Error('macOS installer destination does not match this app');
  if (!/^[a-f0-9]{64}$/.test(item.sha256) || !Number.isSafeInteger(item.bytes) ||
      item.bytes <= 0 || item.bytes > MAX_FULL_APP ||
      !/^downloads\/[a-z0-9-]+\/[a-z0-9.-]+\.pkg$/.test(item.url))
    throw Error('Invalid macOS package release');
  return {kind:'pkg', version:item.version, sha256:item.sha256, bytes:item.bytes, installApp:item.install_app,
    url:distributionBase(catalogURL) + item.url};
}

export function newerFullApp(version, runtime, currentVersion, currentRuntime) {
  const appOrder = compareVersions(version, currentVersion);
  const runtimeOrder = compareVersions(runtime, currentRuntime);
  return [0, 1].includes(appOrder) && [0, 1].includes(runtimeOrder) &&
    (appOrder === 1 || runtimeOrder === 1);
}

// Only Linux currently has a managed full-app installer. macOS and Windows
// runtime replacement belongs to their platform installer integrations.
export function catalogFullAppRelease(app, platform, currentVersion, currentRuntime, catalogURL = CATALOG) {
  if (platform !== 'linux') return null;
  let candidate;
  for (const item of app.downloads ?? []) {
    if (item?.platform !== platform ||
        !newerFullApp(item.version, item.runtime_version, currentVersion, currentRuntime)) continue;
    const order = candidate ? compareVersions(item.version, candidate.version) : 1;
    if (order > 0 || (order === 0 && compareVersions(item.runtime_version, candidate.runtime_version) > 0))
      candidate = item;
  }
  if (!candidate) return null;
  if (!/^[a-f0-9]{64}$/.test(candidate.sha256) ||
      !Number.isSafeInteger(candidate.bytes) || candidate.bytes <= 0 || candidate.bytes > MAX_FULL_APP ||
      !/^downloads\/[a-z0-9-]+\/[a-z0-9.-]+\.tgz$/.test(candidate.url) ||
      typeof candidate.executable !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(candidate.executable))
    throw Error('Invalid full-app release');
  return {kind:'full',version:candidate.version,runtimeVersion:candidate.runtime_version,
    sha256:candidate.sha256,bytes:candidate.bytes,executable:candidate.executable,
    url:distributionBase(catalogURL) + candidate.url};
}
