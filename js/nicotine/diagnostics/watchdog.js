// A failed probe must remain overdue: replacing it every tick would hide a hang.
export class HangWatchdog {
  constructor({now = () => performance.now(), timeout = 30000, probe, recover}) {
    Object.assign(this, {now, timeout, probe, recover});
    this.sequence = 0;
    this.pending = null;
    this.nextProbe = now();
    this.lastTick = this.nextProbe;
  }
  tick() {
    const now = this.now();
    // GTK dispatches both the timer and renderer replies. After a host stall,
    // give the outstanding probe time to answer before declaring a renderer hang.
    if (this.pending && now - this.lastTick >= this.timeout) this.pending.started = now;
    this.lastTick = now;
    if (this.pending) {
      if (now - this.pending.started >= this.timeout) {
        const pending = this.pending;
        this.pending = null;
        this.nextProbe = now + this.timeout;
        this.recover(pending);
      }
      return;
    }
    if (now < this.nextProbe) return;
    this.pending = {id: ++this.sequence, started: now, waitingFor: 'javascript'};
    this.probe(this.pending.id);
  }
  acknowledge(id, phase) {
    if (!this.pending || this.pending.id !== id) return;
    if (phase === 'waiting-for-paint' && !this.pending.focusChanged) {
      if (this.pending.waitingFor === 'javascript') {
        this.pending.waitingFor = 'paint';
        this.pending.started = this.now();
      }
      return;
    }
    this.pending = null;
    this.nextProbe = this.now() + 5000;
  }
  focusChanged() {
    if (this.pending?.waitingFor === 'paint') this.reset();
    // The page's first reply can still be in transit when focus changes.
    // Require that JavaScript reply, then sample paint on the next probe.
    else if (this.pending) this.pending.focusChanged = true;
  }
  reset() { this.pending = null; this.nextProbe = this.now() + 5000; }
}


export const heartbeatPrefix = 'nicotine-watchdog:';
export function heartbeatScript(id, checkPaint) {
  return `(() => {
    const reply = phase => window.webkit.messageHandlers.windowAction.postMessage(
      ${JSON.stringify(heartbeatPrefix)} + JSON.stringify({id: ${id}, phase}));
    if (${checkPaint} && !document.hidden) {
      reply('waiting-for-paint');
      requestAnimationFrame(() => requestAnimationFrame(() => reply('done')));
    } else {
      reply('done');
    }
  })()`;
}
