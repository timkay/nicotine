import { applicationMetadata } from '../application-context.js';
import { currentPackage } from './package-identity.js';
import { Storage } from '../storage.js';
import { File } from '../file.js';
import { validUpdateIdentifier } from './policy.js';
import { wide } from '../text.js';

export { applicationMetadata };

// Startup and the updater share the same record directory and feed selection.
export class UpdateFiles {
  constructor(metadata = applicationMetadata()) {
    if (!validUpdateIdentifier(metadata?.identifier))
      throw Error('Missing stable application identity');
    this.metadata = metadata;
    this.managedPackage = currentPackage();
    this.storage = new Storage();
    this.root = (nicotine.platform === 'android' ? this.storage.environment('HOME') + '/bundles'
      : this.storage.userDirectory()) + '/updates/' + metadata.identifier;
    if (this.managedPackage) {
      // Resolve any MSIX app-data virtualization before handing paths to the
      // unpackaged deployment worker. The package family survives upgrades.
      this.storage.mkdir(this.root);
      this.root = this.storage.realpath(this.root);
    }
    if (metadata.update_catalog !== false && ['linux', 'macos', 'windows', 'android'].includes(nicotine.platform)) {
      if (nicotine.args.includes('--dev-updates')) this.write('development-feed', true);
      if (nicotine.args.includes('--release-updates')) this.remove('development-feed');
      if (this.read('development-feed') === true) {
        const url = 'https://nicotine.thingcontrol.com/downloads/dev-feed/' +
          nicotine.platform + '/' + metadata.identifier + '/manifest.json';
        this.metadata = {...metadata, update_catalog: url};
      }
    }
  }

  read(name, fallback = null) {
    try { return JSON.parse(File.open(this.root + '/' + name + '.json').text()); }
    catch (_) { return fallback; }
  }

  write(name, value) { this.storage.writeText(this.root + '/' + name + '.json', JSON.stringify(value)); }
  remove(name) {
    const path = this.root + '/' + name + '.json';
    if (this.storage.windows) this.storage.libc._wremove(wide(path));
    else this.storage.libc.remove(path);
  }
}
