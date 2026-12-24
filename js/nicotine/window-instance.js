import { Storage } from './storage.js';
import { File } from './file.js';
import { WindowProcess } from './window-process/adapter.js';
import { profileUUID } from './window-state.js';
import { compareVersions } from './version.js';
import { withCleanup } from '../with-cleanup.js';

function read(path) {
  try { return JSON.parse(File.open(path).text()); } catch (_) { return null; }
}

// Keep the locked inode in place. The OS releases ownership even after a crash.
// Activation requests are separate atomic files; they never execute commands.
export class WindowInstance {
  constructor(app) {
    this.storage = new Storage();
    this.process = new WindowProcess();
    const profile = app.browserProfile?.option;
    const scope = typeof profile === 'string' ? 'profile-' + encodeURIComponent(profile)
      : profile === true ? 'private-' + profileUUID() : 'default';
    this.directory = `${this.storage.userDirectory()}/windows/${encodeURIComponent(app.id)}/instances/${scope}`;
    this.storage.mkdir(this.directory);
    this.requestPath = this.directory + '/activate.json';
    this.ownerPath = this.directory + '/owner.json';
    this.lockPath = this.directory + '/owner.lock';
    this.closeLease = this.storage.tryLock(this.lockPath);
    if (!this.closeLease) this.replaceOlder(app.version);
    if (!this.closeLease) {
      this.process.allowActivation?.(read(this.ownerPath)?.pid);
      const payload = app.activationPayload?.();
      this.storage.writeText(this.requestPath, JSON.stringify({token: profileUUID(),
        ...(payload === undefined ? {} : {payload})}));
      // If the owner exited during handoff, this launch can still open the app.
      this.closeLease = this.storage.tryLock(this.lockPath);
    }
    if (this.closeLease) {
      try {
        this.lastRequest = read(this.requestPath)?.token;
        this.owner = {pid: this.process.pid, startTime: this.process.startTime(this.process.pid),
          title: app.title, version: app.version, background: false};
        this.storage.writeText(this.ownerPath, JSON.stringify(this.owner));
      } catch (error) {
        try { this.closeLease(); }
        finally { this.closeLease = null; throw error; }
      }
    }
  }

  replaceOlder(version) {
    const owner = read(this.ownerPath);
    if (!Number.isInteger(owner?.pid) || owner.pid <= 1 || owner.pid === this.process.pid ||
        typeof owner.startTime !== 'string' || compareVersions(owner.version, version) !== -1 ||
        this.process.startTime(owner.pid) !== owner.startTime) return;
    this.storage.writeText(this.requestPath, JSON.stringify({token: profileUUID(), action: 'quit',
      targets: [{pid: owner.pid, startTime: owner.startTime}]}));
    const grace = Date.now() + 3000, deadline = grace + 2000;
    let forced = false;
    while (!(this.closeLease = this.storage.tryLock(this.lockPath))) {
      const current = read(this.ownerPath);
      // Another launch may have acquired the lock while the old app exited.
      if (current?.pid !== owner.pid || current.startTime !== owner.startTime) return;
      if (!forced && Date.now() >= grace) {
        if (compareVersions(current.version, version) !== -1 ||
            this.process.startTime(owner.pid) !== owner.startTime) return;
        this.process.terminate(owner.pid, owner.startTime, true);
        forced = true;
      }
      if (Date.now() >= deadline) throw Error('Cannot stop older app');
      this.process.pause(25);
    }
  }

  get owned() { return Boolean(this.closeLease); }

  setBackground(background) {
    if (!this.owned || this.owner.background === background) return;
    this.owner.background = background;
    this.storage.writeText(this.ownerPath, JSON.stringify(this.owner));
  }

  poll(raise, quit, activate) {
    if (!this.owned || typeof raise !== 'function') return;
    const request = read(this.requestPath);
    if (typeof request?.token !== 'string' || request.token === this.lastRequest) return;
    if (request.targets && !request.targets.some(target => target.pid === this.owner.pid && target.startTime === this.owner.startTime)) return;
    if (request.action === 'quit' || request.action === 'background-quit') { this.lastRequest = request.token; quit?.(); return; }
    if (request.payload !== undefined) activate?.(request.payload);
    raise();
    this.lastRequest = request.token;
  }

  close() {
    return withCleanup(() => this.setBackground(false), () => {
      const release = this.closeLease;
      this.closeLease = null;
      release?.();
    });
  }
}
