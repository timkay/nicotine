import { recordRecoveryOutcome } from './reports.js';
import { showError } from '../error-linux.js';
import { Storage } from '../storage.js';
import { PosixWindowProcess } from '../window-process/posix.js';
import { Adapter as BackgroundAdapter } from '../background/posix.js';
import { Adapter as ReloadAdapter } from '../reload/linux.js';
import { restartArguments } from '../process.js';

const process = () => new PosixWindowProcess('libc.so.6', 19);
// Pin the signal target across parent exit and PID reuse.
function signalParent(c, pid, signal) {
  const fd = c.pidfd_open(pid, 0);
  try {
    if (c.getppid() !== pid) return false;
    if (fd < 0 || c.pidfd_send_signal(fd, signal, null, 0)) {
      if (c.getppid() !== pid) return false;
      throw Error('Cannot signal the unresponsive parent');
    }
    return true;
  } finally { if (fd >= 0) c.close(fd); }
}

// A separate copy of the same app monitors its native event loop. It uses only
// installed libc and bundled JavaScript, not Python or an optional service.
export class HostWatchdog {
  constructor(reports, nativeState) {
    this.reports = reports; this.nativeState = nativeState;
    this.process = process(); this.storage = new Storage();
    this.path = `${reports.directory}/watchdog.json`;
    this.sequence = 0;
    this.config = {pid: reports.pid,
      args: restartArguments(), timeout: 30000,
      restarts: Number(this.storage.environment('NICOTINE_WATCHDOG_RESTARTS')) || 0};
    // This count belongs to the replacement launched by recovery. Ordinary
    // app reloads and child processes must not inherit the same restart.
    this.storage.setEnvironment('NICOTINE_WATCHDOG_RESTARTS', null);
    const optionsAt = this.config.args.length - nicotine.args.length;
    const helperArgs = [...this.config.args.slice(0, optionsAt), '--window-watchdog', this.path, ...this.config.args.slice(optionsAt)];
    try {
      this.tick();
      this.child = new BackgroundAdapter().spawn(helperArgs, true);
    } catch (error) {
      this.close();
      throw error;
    }
  }
  tick() {
    const now = performance.now();
    if (this.lastHeartbeat !== undefined && now - this.lastHeartbeat < 5000) return;
    if (this.child) {
      const status = new Int32Array(1);
      const result = this.process.c.waitpid(this.child, status.buffer, 1); // WNOHANG
      if (result === this.child) {
        this.child = null; // Already reaped. Cleanup must not signal this PID.
        const signal = status[0] & 127;
        throw Error(signal ? 'Window watchdog terminated by signal ' + signal
          : 'Window watchdog exited with status ' + (status[0] >> 8));
      }
      if (result < 0 && new ReloadAdapter().errno() === 10) { // ECHILD
        this.child = null;
        throw Error('Window watchdog is no longer a child of this application');
      }
    }
    // Two healthy minutes clear the restart budget; an immediately recurring
    // hang never launches an endless succession of replacements.
    if (this.lastHeartbeat === undefined || now - this.lastHeartbeat >= this.config.timeout)
      this.healthySince = now;
    const restarts = now - this.healthySince >= 120000 ? 0 : this.config.restarts;
    this.storage.writeText(this.path, JSON.stringify({...this.config, restarts, sequence: ++this.sequence,
      observed: new Date().toISOString(), state: this.reports.snapshot(this.nativeState())}) + '\n');
    this.lastHeartbeat = now;
    this.config.restarts = restarts;
  }
  close() {
    if (this.child) {
      this.process.c.kill(this.child, 15);
      const status = new Int32Array(1);
      while (this.process.c.waitpid(this.child, status.buffer, 0) < 0 && new ReloadAdapter().errno() === 4) {}
      this.child = null;
    }
    this.process.remove(this.path);
    // rmdir only succeeds for a launch that left no diagnostic evidence.
    this.process.c.rmdir(this.reports.directory);
  }
}

export function runHostWatchdog(path) {
  if (nicotine.platform !== 'linux') throw Error('Native-loop watchdog is currently implemented on Linux');
  const adapter = process(), storage = new Storage(), reload = new ReloadAdapter();
  const read = () => JSON.parse(adapter.readText(path));
  let current = read();
  if (current.pid <= 1 || current.pid !== adapter.c.getppid() ||
      !Array.isArray(current.args) || !current.args.every(arg => typeof arg === 'string') ||
      current.timeout !== 30000) throw Error('Invalid native watchdog configuration');
  const pid = current.pid;
  let sequence = current.sequence, changed = performance.now(), lastTick = changed;
  let dismissedSequence;
  for (;;) {
    adapter.c.usleep(500000);
    if (adapter.c.getppid() !== pid) return;
    const now = performance.now();
    current = read();
    if (current.sequence !== sequence || now - lastTick > 10000) {
      sequence = current.sequence; changed = now;
    }
    lastTick = now;
    if (now - changed < current.timeout || current.sequence === dismissedSequence) continue;
    const reportPath = path.replace(/watchdog\.json$/, 'host-watchdog.json');
    const record = {...current.state, format: 1, time: new Date().toISOString(),
      process: pid, engine: 'WebKitGTK', kind: 'host-unresponsive',
      signature: `${current.state.platform}/WebKitGTK/host-unresponsive/native-heartbeat-timeout`,
      reason: 'Native event loop heartbeat missing for 30 seconds',
      lastHeartbeat: current.observed, occurrence: current.restarts + 1,
      recovery: {state: current.restarts >= 3 ? 'restart-budget-exhausted' : 'restarting'}};
    // Persist evidence before sending any signal. A write failure aborts recovery.
    storage.writeText(reportPath, JSON.stringify(record, null, 2) + '\n');
    const resumed = () => {
      if (read().sequence === sequence) return false;
      recordRecoveryOutcome(storage, reportPath, record, 'responsive-before-restart');
      return true;
    };
    if (adapter.c.getppid() !== pid) return;
    if (resumed()) continue;
    let requested = current.restarts < 3;
    if (!requested) {
      const title = current.state.application.title;
      showError({title: `${title} — Error`,
        message: `${title} stopped responding again after three automatic restarts.

Diagnostic report: ${reportPath}`,
        onRestart() { requested = true; }});
      // A user can leave the dialog open while the parent resumes or exits.
      if (adapter.c.getppid() !== pid) return;
      if (resumed()) continue;
    }
    if (!requested) {
      dismissedSequence = sequence;
      continue;
    }
    if (!signalParent(adapter.c, pid, 15)) return;
    const deadline = performance.now() + 5000;
    while (adapter.c.getppid() === pid && performance.now() < deadline) adapter.c.usleep(50000);
    if (adapter.c.getppid() === pid) signalParent(adapter.c, pid, 9);
    while (adapter.c.getppid() === pid) adapter.c.usleep(50000);
    adapter.c.setenv('NICOTINE_WATCHDOG_RESTARTS', String(Math.min(current.restarts + 1, 3)), 1);
    recordRecoveryOutcome(storage, reportPath, record, 'relaunching');
    try { reload.launch(current.args); }
    catch (error) {
      recordRecoveryOutcome(storage, reportPath, record, 'relaunch-failed');
      throw error;
    }
    return;
  }
}
