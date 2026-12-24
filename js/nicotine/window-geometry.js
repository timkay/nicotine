import { Storage } from './storage.js';
import { File } from './file.js';
import { WindowProcess } from './window-process/adapter.js';
import { profileUUID } from './window-state.js';
import { cascadeFrame } from './cascade.js';
import { visibleFrame } from './window-visibility.js';

function validFrame(frame) {
  return Array.isArray(frame) && frame.length === 4 && frame.every(Number.isFinite) &&
    frame[2] > 0 && frame[3] > 0 && frame[2] <= 32768 && frame[3] <= 32768;
}

function read(path) {
  try { return JSON.parse(File.open(path).text()); }
  catch (_) { return null; } // Missing or damaged preferences use the adapter's defaults.
}

// Each window owns one live record. No registry lock or shutdown marker is
// needed: OS process identity distinguishes a live owner from a crashed one.
export class WindowGeometry {
  constructor(id, pid, cascadeGroup = id) {
    this.storage = new Storage();
    this.process = new WindowProcess();
    this.directory = `${this.storage.userDirectory()}/windows/${encodeURIComponent(id)}`;
    this.savedPath = `${this.directory}/geometry.json`;
    // Related windows may share collision detection without sharing saved geometry.
    this.liveDirectory = `${this.storage.userDirectory()}/windows/${encodeURIComponent(cascadeGroup)}`;
    this.path = `${this.liveDirectory}/live-${profileUUID()}.json`;
    pid ??= this.process.pid;
    this.identity = {pid, startTime: this.process.startTime(pid)};
    if (typeof this.identity.startTime !== 'string') throw Error('Cannot identify this window process');
    this.frame = null;
    this.closed = false;
    this.writeFailures = new Map();
  }

  occupied() {
    const frames = [];
    let names;
    try { names = this.process.list(this.liveDirectory); }
    catch (_) { return frames; } // A missing or inaccessible directory cannot supply collision data.
    for (const name of names) {
      if (!/^live-[a-f0-9-]+\.json$/.test(name)) continue;
      const path = `${this.liveDirectory}/${name}`;
      if (path === this.path) continue;
      const record = read(path);
      if (!record || !Number.isInteger(record.pid) || record.pid <= 0 ||
          typeof record.startTime !== 'string' || !validFrame(record.frame)) continue;
      const start = this.process.startTime(record.pid);
      // An access error cannot establish that the owner has exited.
      if (start === undefined || start === record.startTime) frames.push(record.frame);
      else this.process.remove(path);
    }
    return frames;
  }

  place(fallback, area, cascade = false, yUp = false) {
    if (this.frame) return this.frame;
    const occupied = this.occupied();
    const saved = read(this.savedPath);
    const frame = validFrame(saved?.frame) ? saved.frame : fallback;
    // Preserve an unoccupied position exactly, including positions at an edge.
    let result = visibleFrame(frame, [area]);
    const cursor = {x: result[0], y: result[1]};
    const visited = new Set();
    while (cascade && occupied.some(other => Math.abs(other[0] - result[0]) < 8 && Math.abs(other[1] - result[1]) < 8)) {
      // A position can be crossed twice while heading toward different corners.
      const key = [cursor.x, cursor.y, cursor.dx, cursor.dy].join(',');
      if (visited.has(key)) break; // A full/tiny screen cannot supply unlimited positions.
      visited.add(key);
      result = cascadeFrame(cursor, result, area, yUp);
    }
    this.observe(result);
    return result;
  }

  observe(frame) {
    if (this.closed || !validFrame(frame)) return;
    const changed = !this.frame?.every((value, i) => value === frame[i]);
    if (changed) this.frame = frame.slice();
    if (changed || this.writeFailures.has(this.path))
      this.writeRecord(this.path, {...this.identity, frame: this.frame});
    if (changed || this.writeFailures.has(this.savedPath)) this.save();
  }

  save() {
    if (this.frame) this.writeRecord(this.savedPath, {frame: this.frame});
  }

  writeRecord(path, record) {
    // Position persistence is optional to a running window. Storage keeps the
    // previous file intact on failure; retry on the next observation or close.
    const text = JSON.stringify(record) + '\n';
    try {
      this.storage.writeText(path, text);
      this.writeFailures.delete(path);
    } catch (error) {
      const message = String(error.message || error);
      if (this.writeFailures.get(path) !== message) {
        console.error(`Window geometry could not be saved (${path}): ${message}`);
      }
      this.writeFailures.set(path, message);
    }
  }

  close() {
    if (this.closed) return;
    this.save();
    this.process.remove(this.path);
    this.closed = true;
  }
}
