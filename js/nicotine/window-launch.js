import { Storage } from './storage.js';
import { File } from './file.js';
import { WindowProcess } from './window-process/adapter.js';
import { profileUUID } from './window-state.js';
import { RunningApps } from './running-app.js';

function read(path) {
  try { return JSON.parse(File.open(path).text()); } catch (_) { return null; }
}

import { compareVersions } from './version.js';
export { compareVersions } from './version.js';

// No live/version files: discover background handoffs from OS process metadata.
// Reuse the existing activation channel for orderly quit, then force-stop a
// confirmed older background app that has not closed within the grace period.
export class WindowLaunch {
  constructor(app) {
    this.storage = new Storage();
    this.process = new WindowProcess();
    this.dataDirectory = this.storage.userDirectory();
    this.directory = `${this.dataDirectory}/windows/${encodeURIComponent(app.id)}/instances`;
    this.storage.mkdir(this.directory);
    this.storage.mkdir(this.directory + '/default');
    this.requestPath = this.directory + '/default/activate.json';
    this.running = new RunningApps(this.process);
    this.identifier = app.identifier || app.id;
    this.version = app.version;
    this.startTime = this.process.startTime(this.process.pid);
    if (typeof this.startTime !== 'string') throw Error('Cannot identify app process');
  }

  prepare() {
    const deadline = Date.now() + 10000;
    while (!(this.unlock = this.storage.tryLock(this.directory + '/startup.lock'))) {
      if (Date.now() >= deadline) throw Error('Another app launch is still starting');
      this.process.pause(25);
    }
    const older = this.running.list().filter(app => app.pid !== this.process.pid &&
      app.identifier === this.identifier && this.storage.samePath(app.dataDirectory, this.dataDirectory) &&
      compareVersions(app.version, this.version) === -1);
    if (!older.length) return;
    this.storage.writeText(this.requestPath, JSON.stringify({token: profileUUID(), action: 'quit',
      targets: older.map(({pid, startTime}) => ({pid, startTime}))}));
    const alive = app => {
      const start = this.process.startTime(app.pid);
      return start === undefined || start === app.startTime;
    };
    const grace = Date.now() + 3000;
    while (older.some(alive) && Date.now() < grace) this.process.pause(25);
    for (const app of older.filter(alive)) {
      // Re-read the handoff and image metadata before using a process handle.
      const current = this.running.get(app.pid);
      if (current?.startTime === app.startTime && current.identifier === this.identifier &&
          this.storage.samePath(current.dataDirectory, this.dataDirectory) && compareVersions(current.version, this.version) === -1)
        this.process.terminate(app.pid, app.startTime, true);
    }
    const stopped = Date.now() + 2000;
    while (older.some(alive)) {
      if (Date.now() >= stopped) throw Error('Cannot stop older background app');
      this.process.pause(25);
    }
  }

  ready() { this.unlock?.(); this.unlock = null; }

  poll(quit) {
    const request = read(this.requestPath);
    if (!this.stopping && request?.action === 'quit' && request.targets?.some(target =>
        target.pid === this.process.pid && target.startTime === this.startTime)) {
      this.stopping = true;
      quit();
    }
  }

  close() {
    this.ready();
  }
}
