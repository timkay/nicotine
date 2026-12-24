import { updateLaunch } from './updates/launch.js';

export const launchSuccessDelay = 3000;

export function defaultLaunchSuccess({elapsed, exited}) {
  // A controlled exit proves startup completed, regardless of command status.
  return exited || elapsed >= launchSuccessDelay;
}

// The application loop calls poll; a separate thread or elapsed wall time alone
// cannot acknowledge a hung loop. A custom hook replaces both default criteria.
export class LaunchHealth {
  constructor(app) {
    this.app = app;
    this.started = Date.now();
    this.failed = false;
    this.successful = false;
  }

  poll(exited = false, exitCode = null) {
    if (this.failed || this.successful) return;
    if (this.app.callbackFailure) {
      this.failed = true;
      return;
    }
    let successful;
    try {
      successful = this.app.isLaunchSuccessful({
        elapsed: Math.max(0, Date.now() - this.started), exited, exitCode,
      });
    } catch (error) {
      this.failed = true;
      throw error;
    }
    if (successful === true) this.successful = updateLaunch.success?.() === true;
  }
}
