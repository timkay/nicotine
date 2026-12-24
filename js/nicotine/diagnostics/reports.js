import { Storage } from '../storage.js';

function writeReport(storage, path, report) {
  storage.writeText(path, JSON.stringify(report, null, 2) + '\n');
}

// The initial report is already on disk. A later write failure must not
// interrupt recovery, especially after the watchdog has stopped the parent.
export function recordRecoveryOutcome(storage, path, report, state) {
  report.recovery = {state, time: new Date().toISOString()};
  try { writeReport(storage, path, report); }
  catch (error) { console.error(`Could not record recovery outcome ${state}: ${error.message}`); }
}

// Every launch owns a directory, so simultaneous instances never overwrite
// each other's evidence. Reports remain available across rebuilds and restarts.
export class FailureReports {
  constructor(app) {
    this.app = app;
    this.storage = new Storage();
    this.pid = this.storage.windows ? this.storage.kernel.GetCurrentProcessId() : this.storage.libc.getpid();
    const started = new Date().toISOString().replace(/[:.]/g, '-');
    this.directory = `${app.directory}/diagnostics/${started}-${this.pid}`;
    this.events = [];
    this.counts = new Map();
    this.sequence = 0;
  }

  event(name) {
    // Event names only; never bridge payloads, passwords, keys or page content.
    if (typeof name !== 'string' || !/^[a-zA-Z0-9_.:-]{1,80}$/.test(name)) return;
    const time = new Date().toISOString(), last = this.events.at(-1);
    if (last?.name === name) { last.count++; last.time = time; return; }
    this.events.push({name, count: 1, time});
    if (this.events.length > 64) this.events.shift();
  }

  snapshot(native) {
    const {id, title, version, state} = this.app;
    const {width, height, x, y, top, compact, fullscreen} = state;
    return {
      application: {id, title, version, sourceSha256: nicotine.packaged ? nicotine.directory().source_sha256 : undefined},
      platform: nicotine.platform,
      window: {width, height, x, y, top, compact, fullscreen},
      recentEvents: this.events.map(event => ({...event})), native,
      snapshot: this.app.diagnosticState?.(),
    };
  }

  capture({engine, kind, reason, native}) {
    const signature = `${nicotine.platform}/${engine}/${kind}/${reason}`;
    const occurrence = (this.counts.get(signature) || 0) + 1;
    const record = {
      path: `${this.directory}/${++this.sequence}.json`,
      report: {
        format: 1, time: new Date().toISOString(), signature, occurrence,
        ...this.snapshot(native), process: this.pid, engine, kind, reason,
        recovery: {state: 'captured'},
      },
    };
    this.write(record);
    this.counts.set(signature, occurrence);
    return record;
  }

  outcome(record, state) {
    recordRecoveryOutcome(this.storage, record.path, record.report, state);
  }

  write(record) {
    // Atomic replacement, private user directory and 0600 files on POSIX.
    writeReport(this.storage, record.path, record.report);
  }
}
