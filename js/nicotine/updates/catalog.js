import { Storage } from '../storage.js';
import { File } from '../file.js';
import { utf8 } from '../text.js';
import { CATALOG, CHECK_INTERVAL, parseCatalog } from './policy.js';
import { sha256 } from '../hash.js';
import { encodeText } from '../encode-text.js';

// One catalog per OS user/sandbox; each app still owns its downloaded bundles.
// OS file locks disappear when their owner exits, including crashes. The stable
// lock file is never deleted: deleting it could create two independent owners.
export class CatalogCache {
  constructor(url = CATALOG) {
    if (!url) throw Error('Updates are disabled by this app');
    this.url = url;
    this.storage = new Storage();
    this.root = this.storage.userDirectory();
    const name = 'update-catalog' + (url === CATALOG ? '' : '-' + sha256(encodeText(url)));
    this.path = this.root + '/' + name + '.json';
    this.lockPath = this.root + '/' + name + '.lock';
  }
  read() {
    try {
      const record = JSON.parse(utf8(File.open(this.path).bytes(5 * 1048576)));
      if (record?.text !== undefined) parseCatalog(record.text);
      if (record && typeof record === 'object') return record;
    } catch (_) {}
    return {};
  }
  pause(milliseconds) {
    if (this.storage.windows) this.storage.kernel.Sleep(milliseconds);
    else this.storage.libc.usleep(milliseconds * 1000);
  }
  async get(fetch, {force = false, wait = milliseconds => this.pause(milliseconds)} = {}) {
    const started = Date.now(), deadline = started + 65000;
    for (;;) {
      const saved = this.read(), now = Date.now();
      const fresh = Number.isFinite(saved.checked) && saved.checked <= now &&
        (force ? saved.checked >= started - 1000 : now - saved.checked < CHECK_INTERVAL);
      if (fresh && typeof saved.text === 'string') return saved.text;
      // Share recent failures too, so ten waiting apps do not retry in a burst.
      if (saved.error && Number.isFinite(saved.attempted) && saved.attempted <= now && now - saved.attempted < 1000) {
        const error = Error('Shared update catalog check failed; try again shortly');
        error.status = saved.status;
        throw error;
      }
      const release = this.storage.tryLock(this.lockPath);
      if (release) {
        try {
          // A competing process may have completed between our read and lock.
          const current = this.read();
          if (current.checked !== saved.checked || current.attempted !== saved.attempted) continue;
          try {
            const text = utf8(await fetch(this.url, 2 * 1048576));
            parseCatalog(text);
            this.storage.writeText(this.path, JSON.stringify({checked: Date.now(), text}));
            return text;
          } catch (error) {
            const record = error?.status === 404 ? {} : saved;
            this.storage.writeText(this.path, JSON.stringify({...record, attempted: Date.now(), error: true, status:error?.status}));
            throw error;
          }
        } finally { release(); }
      }
      if (now >= deadline) throw Error('Shared update catalog check timed out');
      await wait(100);
    }
  }
}
