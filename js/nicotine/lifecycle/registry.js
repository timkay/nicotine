import { Storage } from '../storage.js';
import { File } from '../file.js';
import { WindowProcess } from '../window-process/adapter.js';
import { profileUUID } from '../window-state.js';

function read(path) {
  try { return JSON.parse(File.open(path).text()); } catch (_) { return null; }
}

// Reuse live instance ownership and its activation mailbox; never signal a raw
// PID. Every request is revalidated against both the registry and OS start time.
export class BackgroundApps {
  constructor() {
    this.storage = new Storage();
    this.process = new WindowProcess();
    this.root = this.storage.userDirectory() + '/windows';
  }
  folders(path) {
    try { return this.process.list(path).filter(name => name !== '.' && name !== '..'); }
    catch (_) { return []; }
  }
  list() {
    const result = [];
    for (const folder of this.folders(this.root)) {
      let id;
      try { id = decodeURIComponent(folder); } catch (_) { continue; }
      for (const scope of this.folders(this.root + '/' + folder + '/instances')) {
        const entry = this.current({id, scope});
        if (entry) result.push(entry);
      }
    }
    return result;
  }
  directory(record) {
    if (typeof record?.id !== 'string' || !record.id || ['.', '..'].includes(record.id) || typeof record.scope !== 'string' ||
        !/^[a-zA-Z0-9_%.-]+$/.test(record.scope) || ['.', '..'].includes(record.scope)) return null;
    return this.root + '/' + encodeURIComponent(record.id) + '/instances/' + record.scope;
  }
  current(record) {
    const directory = this.directory(record);
    if (!directory) return null;
    const owner = read(directory + '/owner.json');
    if (owner?.background !== true || !Number.isInteger(owner.pid) || owner.pid <= 0 || typeof owner.startTime !== 'string' ||
        this.process.startTime(owner.pid) !== owner.startTime) return null;
    return {id: record.id, scope: record.scope, pid: owner.pid, startTime: owner.startTime,
      name: owner.title || record.id, title: owner.title || record.id, version: owner.version || ''};
  }
  request(record, action) {
    const current = this.current(record);
    if (!current || current.pid !== record.pid || current.startTime !== record.startTime) return false;
    if (action === 'show') this.process.allowActivation?.(current.pid);
    this.storage.writeText(this.directory(current) + '/activate.json', JSON.stringify({token: profileUUID(), action,
      targets: [{pid: current.pid, startTime: current.startTime}]}));
    return true;
  }
  show(record) { return this.request(record, 'show'); }
  quit(record) { return this.request(record, 'background-quit'); }
}
