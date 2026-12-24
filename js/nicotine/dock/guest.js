import {DockRegistry, readRecord} from './registry.js';
import {profileUUID} from '../window-state.js';
import {File} from '../file.js';
import {base64} from '../../base64.js';
import {applicationCommand} from '../process.js';

// A guest preserves its standalone window. Only its content changes native host.
export class DockGuest {
  constructor(app, native) {
    this.app = app;
    this.native = native;
    this.registry = new DockRegistry();
    this.id = profileUUID();
    this.record = {...this.registry.identity(), id:this.id, kind:'guest', appId:app.id,
      name:app.title, version:app.version, protocol:2, launch:applicationCommand(),
      icon:'data:image/png;base64,' + base64(File.icon())};
    const host = readRecord(this.registry.path('host'));
    this.waitingUntil = host?.kind === 'host' && this.registry.live(host) ? Date.now() + 2000 : null;
    this.registry.write(this.id, this.record);
    this.raise = app.raise;
    app.raise = () => this.host ? this.requestSelection() : this.raise();
    this.withWindowParent = app.withWindowParent;
    app.withWindowParent = launch => this.host?.windowParent
      ? launch(this.host.windowParent) : this.withWindowParent ? this.withWindowParent(launch) : launch(null);
  }
  requestSelection() {
    this.record.select = Date.now();
    this.registry.write(this.id, this.record);
  }
  open() {
    if (!this.startupPending) this.native.show();
  }
  get startupPending() { return !!this.waitingUntil; }
  poll() {
    if (this.host && this.registry.live(this.host) === false) this.detach();
    this.native.poll?.();
    if (this.waitingUntil && Date.now() >= this.waitingUntil) this.showStandalone();
    const request = readRecord(this.registry.path(this.id, '-command'));
    if (!request || request.token === this.token || request.target?.pid !== this.record.pid ||
        request.target?.startTime !== this.record.startTime) return;
    const attaching = request.action === 'attach' && !this.host;
    const liveHost = attaching && this.registry.live(request.host);
    if (liveHost === undefined) return; // Retry this same command when the host identity can be checked.
    this.token = request.token;
    if (liveHost) {
      // Native background close can minimize instead of hiding. Preserve both
      // states when the Dock later releases or recovers this guest window.
      if (!this.waitingUntil || this.hidden === undefined)
        this.hidden = !!(this.app.lifecycle?.hidden || this.app.isMinimized?.());
      this.host = request.host;
      try { this.native.attach(request.socket); this.waitingUntil = null; }
      catch (error) { this.host = null; this.record.error = error.message; this.showStandalone(); }
      this.refreshSettingsParent();
    } else if (request.action === 'detach') this.detach(request.temporary ? true : request.show ? false : this.hidden, !!request.temporary);
    else if (request.action === 'close' && this.host) {
      // Unparent without flashing a standalone window, then use the same
      // close policy as the window's X (including background operation).
      this.closeWindow();
    }
    else if (request.action === 'standalone') this.showStandalone();
    else if (request.action === 'menu' && this.host) {
      this.app.showDockMenu?.();
    }
    this.record.docked = !!this.host;
    this.registry.write(this.id, this.record);
  }
  showStandalone() {
    this.waitingUntil = null;
    this.native.show();
  }
  closeWindow() {
    this.detach(true);
    this.app.requestClose();
  }
  detach(hidden = this.hidden, temporary = false) {
    if (!this.host) return;
    this.native.detach(hidden);
    if (this.app.lifecycle && !temporary) { this.app.lifecycle.hidden = hidden; this.app.lifecycle.refresh(); }
    this.host = null;
    if (temporary) this.waitingUntil = Date.now() + 2000;
    this.refreshSettingsParent();
    this.record.docked = false;
    this.registry.write(this.id, this.record);
  }
  close() {
    this.closeWatch?.();
    this.detach();
    this.registry.removeGuest(this.id);
    this.app.raise = this.raise;
    this.app.withWindowParent = this.withWindowParent;
  }
  refreshSettingsParent() {
    const session = this.app.settingsAppSession;
    if (!session) return;
    // An existing Settings companion follows the visible owner on dock/eject.
    this.app.withWindowParent(parent => {
      session.windowParent = parent;
      session.publish(this.app);
    });
  }
}
