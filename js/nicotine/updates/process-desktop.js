import { WindowProcess } from '../window-process/adapter.js';
import { Adapter } from '../background/adapter.js';
import { Storage } from '../storage.js';

export class UpdateProcess {
  constructor() {
    this.desktop = true;
    this.process = new WindowProcess();
    this.children = new Set();
  }

  identity() {
    const pid = this.process.pid;
    return {pid, startTime: this.process.startTime(pid)};
  }

  alive(identity) {
    if (!identity || typeof identity.startTime !== 'string') return false;
    const start = this.process.startTime(identity.pid);
    return start === undefined || start === identity.startTime;
  }

  spawn(mode, token = '') {
    const pid = this.spawnWorker(
      [...nicotine.args, '--nicotine-update-worker=' + mode + (token ? ':' + token : '')]);
    const windows = nicotine.platform === 'windows';
    if (!windows) this.children.add(pid);
    this.worker = {pid, token, startTime: windows ? this.process.startTime(pid) : undefined};
  }

  workerExited(token) {
    const worker = this.worker;
    if (!worker || worker.token !== token) return false;
    if (nicotine.platform !== 'windows') return !this.children.has(worker.pid);
    if (worker.startTime === null) return true;
    const start = this.process.startTime(worker.pid);
    return start === null || (start !== undefined && worker.startTime !== undefined && start !== worker.startTime);
  }

  spawnWorker(args) {
    const adapter = new Adapter();
    const path = new Storage().realpath(nicotine.bundlePath);
    const installed = nicotine.isInstalledBundle(path);
    const command = installed ? [nicotine.executable, ...args] : [nicotine.executable, path, ...args];
    const resume = {executable:nicotine.executable, path, backgrounded:true, arguments:command};
    const environment = {
      // Launcher consumes the positional bundle argument. A continuation would
      // bypass Launcher and pass that argument to the selected app a second time.
      NICOTINE_RESUME: installed ? JSON.stringify(resume) : null,
      NICOTINE_APP: JSON.stringify(resume),
      NICOTINE_SETTINGS_RESUME: null,
    };
    const previous = Object.fromEntries(Object.keys(environment).map(name => [name, adapter.environment(name) || null]));
    try {
      for (const [name, value] of Object.entries(environment)) adapter.setEnvironment(name, value);
      return adapter.spawn(command, true);
    } finally {
      for (const [name, value] of Object.entries(previous)) adapter.setEnvironment(name, value);
    }
  }

  poll() {
    for (const pid of this.children) {
      const result = this.process.c.waitpid(pid, new ArrayBuffer(4), 1);
      if (result === pid || (result < 0 && this.process.startTime(pid) === null)) this.children.delete(pid);
    }
  }
}
