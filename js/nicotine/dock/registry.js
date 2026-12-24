import {Storage} from '../storage.js';
import {File} from '../file.js';
import {WindowProcess} from '../window-process/adapter.js';
import {profileUUID} from '../window-state.js';
import {Adapter as FileIdentity} from '../reload/adapter.js';

export function readRecord(path) {
  try { return JSON.parse(File.open(path).text()); } catch (_) { return null; }
}
export class DockRegistry {
  constructor() {
    this.storage = new Storage();
    this.process = new WindowProcess();
    this.files = new FileIdentity();
    this.records = new Map();
    this.root = this.storage.userDirectory() + '/dock';
    this.storage.mkdir(this.root);
  }
  live(record) {
    if (!record || !Number.isInteger(record.pid) || record.pid <= 0 || typeof record.startTime !== 'string') return false;
    const start = this.process.startTime(record.pid);
    return start === undefined ? undefined : start === record.startTime;
  }
  identity() { return {pid:this.process.pid, startTime:this.process.startTime(this.process.pid)}; }
  path(id, suffix = '') {
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw Error('Invalid Dock instance');
    return this.root + '/' + id + suffix + '.json';
  }
  write(id, record, suffix = '') { this.storage.writeText(this.path(id, suffix), JSON.stringify(record)); }
  removeGuest(id) {
    this.process.remove(this.path(id));
    this.process.remove(this.path(id, '-command'));
  }
  list(unknown) {
    // Commands are mailboxes, not guests. Atomic replacement changes the file
    // identity, so unchanged names/icons need decoding only once per generation.
    const names = new Set(this.process.list(this.root).filter(name =>
      /^[a-zA-Z0-9_-]+\.json$/.test(name) && !name.endsWith('-command.json')));
    for (const name of this.records.keys()) if (!names.has(name)) this.records.delete(name);
    const guests = [];
    for (const name of names) {
      const path = this.root + '/' + name;
      const stamp = this.files.fingerprint(path);
      let cached = this.records.get(name);
      if (stamp !== null && (!cached || cached.stamp !== stamp)) {
        const record = readRecord(path);
        // A transient read failure must not discard a still-running guest.
        // Do not cache the failure: try again on the next scan.
        if (record) {
          cached = {stamp, record};
          this.records.set(name, cached);
        }
      }
      const record = cached?.record;
      if (!record || name !== record.id + '.json' || record.id === 'host') continue;
      if (record.kind === 'closed') {
        this.removeGuest(record.id);
        this.records.delete(name);
      } else if (record.kind === 'guest' && Number.isInteger(record.pid) && record.pid > 0 &&
                 typeof record.startTime === 'string') {
        const live = this.live(record);
        if (live) guests.push(record);
        else if (live === undefined) unknown?.add(record.id);
        else {
          this.removeGuest(record.id);
          this.records.delete(name);
        }
      }
    }
    return guests;
  }
  requestLaunch(command) {
    const host = readRecord(this.path('host'));
    if (host?.kind !== 'host' || !this.live(host)) return;
    const id = 'launch-' + profileUUID();
    this.write(id, {kind:'launch', host:this.identityOf(host), command, created:Date.now()});
  }
  takeLaunchRequests(guests) {
    const matches = [];
    for (const [filename, {record}] of this.records) {
      if (record.kind !== 'launch' || !filename.startsWith('launch-')) continue;
      const current = this.identity();
      if (Array.isArray(record.command) && record.command.length && record.host?.pid === current.pid && record.host.startTime === current.startTime &&
          Date.now() - record.created < 120000) {
        const [executable, ...args] = record.command;
        const guest = guests.find(({launch}) => Array.isArray(launch) &&
          launch.length === record.command.length && args.every((arg, index) => arg === launch[index + 1]) &&
          this.storage.samePath(executable, launch[0]));
        if (!guest) continue;
        matches.push({guest, created:record.created});
      }
      this.process.remove(this.root + '/' + filename);
      this.records.delete(filename);
    }
    // Dock selects the final match. Mailbox enumeration order varies by filesystem.
    matches.sort((a, b) => a.created - b.created);
    return matches.map(match => match.guest);
  }
  command(record, command) {
    const current = readRecord(this.path(record.id));
    if (!this.live(current) || current.pid !== record.pid || current.startTime !== record.startTime) return;
    this.write(record.id, {...command, token:profileUUID(), target:this.identityOf(record)}, '-command');
  }
  identityOf(record) { return {pid:record.pid, startTime:record.startTime}; }
}
