import { WindowProcess } from './window-process/adapter.js';
import { bundleIdentity } from './bundle-identity.js';
export { bundleIdentity } from './bundle-identity.js';

export class RunningApps {
  constructor(process = new WindowProcess(), identify = bundleIdentity) {
    this.process = process;
    this.identify = identify;
  }
  get(pid) {
    try {
      const startTime = this.process.startTime(pid);
      if (typeof startTime !== 'string') return null;
      const launch = this.process.launchMetadata(pid);
      if (!launch || launch.backgrounded !== true || typeof launch.path !== 'string') return null;
      const path = nicotine.platform === 'linux' && launch.path === launch.executable ? `/proc/${pid}/exe` : launch.path;
      const metadata = this.identify(path);
      if (!metadata || typeof metadata.identifier !== 'string' || typeof metadata.version !== 'string' ||
          this.process.startTime(pid) !== startTime) return null;
      return {pid, startTime, path:launch.path, dataDirectory:launch.dataDirectory,
        identifier:metadata.identifier, version:metadata.version, title:metadata.title};
    } catch (_) { return null; } // Exits, denied reads and unknown launches are not targets.
  }
  list() {
    return this.process.pids().map(pid => this.get(pid)).filter(Boolean);
  }
}

