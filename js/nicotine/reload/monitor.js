// Poll file identities, then validate a stable replacement before requesting exit.
// This policy has no GUI or native calls and is shared by every Window.
export class ReloadMonitor {
  constructor({paths, dependencies, fingerprint, validate, restart, report, now = () => performance.now()}) {
    Object.assign(this, {paths, fingerprint, validate, restart, report, now});
    this.dependencies = dependencies?.filter(path => !paths.includes(path));
    this.baseline = this.snapshot();
    this.nextCheck = now() + 1000;
    this.candidate = null;
    this.rejected = null;
    this.requested = false;
  }

  snapshot() {
    const values = this.paths.map(path => this.fingerprint(path));
    if (values.includes(null)) return null;
    // An old import can disappear in a valid update. Validate the new graph
    // before restarting, even when an earlier dependency is now missing.
    for (const path of this.dependencies ?? []) values.push(this.fingerprint(path));
    return JSON.stringify(values);
  }

  poll() {
    const now = this.now();
    if (this.requested || now < this.nextCheck) return;
    this.nextCheck = now + 1000;
    const current = this.snapshot();
    if (current === null || current === this.baseline) {
      this.candidate = null;
      return;
    }
    if (this.candidate !== current) {
      this.candidate = current;
      this.changedAt = now;
      return;
    }
    if (now - this.changedAt < 2000) return;
    if (current === this.rejected && now < this.retryAt) return;
    try {
      this.validate();
      if (this.snapshot() !== current) { this.candidate = null; return; }
      this.requested = true;
      this.restart();
    } catch (error) {
      this.requested = false;
      // A new static import can arrive after validation, outside the startup graph.
      this.retryAt = this.dependencies ? now + 10000 : Infinity;
      if (this.rejected !== current) this.report(error);
      this.rejected = current;
    }
  }
}
