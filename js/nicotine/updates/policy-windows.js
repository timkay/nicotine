import { compareVersions } from '../version.js';
import { CATALOG, distributionBase, MAX_FULL_APP } from './policy.js';

// Four-part package versions are independent of app and runtime versions.
export function packageVersion(value) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)) return null;
  const parts = value.split('.').map(Number);
  return parts.every(part => part <= 65535) ? parts : null;
}
export function newerPackage(candidate, installed) {
  const left = packageVersion(candidate), right = packageVersion(installed);
  if (!left || !right) return false;
  for (let index = 0; index < 4; index++) {
    if (left[index] !== right[index]) return left[index] > right[index];
  }
  return false;
}
export function windowsPackageRelease(app, installed, appVersion, catalogURL = CATALOG) {
  let item;
  let sawDowngrade = false;
  for (const download of app.downloads ?? []) {
    if (download?.platform !== 'windows' || download.format !== 'msix' ||
        download.package_identity !== installed.name || download.publisher !== installed.publisher ||
        download.architecture !== installed.architecture ||
        !newerPackage(download.package_version, item?.package_version ?? installed.version)) continue;
    if (compareVersions(download.version, appVersion) === -1) sawDowngrade = true;
    else item = download;
  }
  if (!item && sawDowngrade) throw Error('Windows package would downgrade the installed app');
  if (!item) return null;
  if (compareVersions(item.version, appVersion) === null ||
      !/^[a-f0-9]{64}$/.test(item.sha256) || !Number.isSafeInteger(item.bytes) ||
      item.bytes <= 0 || item.bytes > MAX_FULL_APP || item.application_id !== 'App' ||
      item.executable !== 'app.exe' || typeof item.runtime_version !== 'string' ||
      !/^\d+(\.\d+)+$/.test(item.runtime_version) ||
      !/^downloads\/[a-z0-9-]+\/[A-Za-z0-9][A-Za-z0-9._-]*\.msix$/i.test(item.url))
    throw Error('Invalid Windows package release');
  return {kind:'msix',version:item.version,runtimeVersion:item.runtime_version,
    packageVersion:item.package_version,identity:item.package_identity,publisher:item.publisher,
    architecture:item.architecture,sha256:item.sha256,bytes:item.bytes,
    url:distributionBase(catalogURL) + item.url};
}
