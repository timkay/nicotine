import { androidWebsiteStatus, catalogFullAppRelease, macPackageRelease, requireCatalogApp, storeStatus } from './policy.js';
import { windowsPackageRelease } from './policy-windows.js';

// Catalog interpretation is shared by background checks and download workers.
export function selectUpdate(catalog, metadata, {platform, runtimeVersion, source, fullApp, channel}) {
  const app = requireCatalogApp(catalog, metadata.identifier);
  const storeInstallation = ['microsoft-store', 'apple-app-store', 'google-play'].includes(channel?.channel);
  const full = storeInstallation ? null : fullApp?.installed
    ? windowsPackageRelease(app, fullApp.installed, metadata.version, source)
    : fullApp && platform === 'macos'
    ? macPackageRelease(app, metadata.version, source, fullApp.installedAppName())
    : fullApp ? catalogFullAppRelease(app, platform, metadata.version, runtimeVersion, source) : null;
  const status = channel?.channel === 'android-direct'
    ? androidWebsiteStatus(app, metadata, channel.packageName, source)
    : channel ? storeStatus(app, channel.channel, metadata.version, channel.packageName)
    : {known:false, release:null};
  return {full, release:status.release};
}
