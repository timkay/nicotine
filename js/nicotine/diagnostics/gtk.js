import { HangWatchdog, heartbeatPrefix, heartbeatScript } from './watchdog.js';
import { HostWatchdog } from './host-watchdog.js';
import { FailureReports } from './reports.js';
import { errorMessage } from '../error-description.js';
import { ErrorWindow } from '../error-window.js';

// Capture native renderer failures before any reload. Recovery is opt-in:
// the app must reconstruct its page from state owned outside the renderer.
export class GtkWebViewDiagnostics {
  constructor(app, web, connect, loadPage) {
    this.app = app;
    this.web = web;
    this.loadPage = loadPage;
    this.webkit = Native.library('libwebkit2gtk-4.1.so.0');
    this.recoveryTimes = [];
    this.reports = app.failureReports = new FailureReports(app);
    this.watchdog = app.recoverWebView ? new HangWatchdog({
      probe: id => {
        const gtk = Native.library('libgtk-3.so.0');
        // Background/occluded pages may pause animation frames. Check painting
        // only while this window is active; check JavaScript on every probe.
        app.evaluate(heartbeatScript(id, Boolean(gtk.gtk_window_is_active(app.window))));
      },
      recover: pending => this.probeTimedOut(pending),
    }) : null;
    app.webViewRestoreFailed = reason => this.restorationFailed('restoration-failed', reason);
    app.webViewReady = () => {
      if (this.recovering) {
        this.reports.outcome(this.recovering, 'restored');
        this.recovering = null;
      }
      this.restoringAt = null;
      this.watchdog?.reset();
    };
    connect(web, 'web-process-terminated', 'void', [null, 0, null], (_web, reason) => this.terminated(reason));
    if (app.recoverWebView) {
      // A background window may suspend frame callbacks. If focus returns
      // just before the deadline, measure the newly visible page afresh.
      connect(app.window, 'notify::is-active', 'void', [null, null, null], () => this.watchdog.focusChanged());
      connect(web, 'load-changed', 'void', [null, 0, null], (_web, event) => {
        if (this.recovering) {
          const phase = ['started', 'redirected', 'committed', 'finished'][event];
          if (phase) this.reports.event('recovery.load.' + phase);
        }
      });
    }
    connect(web, 'notify::is-web-process-responsive', 'void', [null, null, null], () => {
      if (!this.webkit.webkit_web_view_get_is_web_process_responsive(web)) {
        if (!this.hang) { this.hang = this.capture('unresponsive', 'WebKit responsiveness notification'); this.hangAt = performance.now(); }
      } else if (this.hang) {
        this.reports.outcome(this.hang, 'responsive-without-reload');
        this.hang = null;
      }
    });
    if (app.recoverWebView) {
      try { this.hostWatchdog = new HostWatchdog(this.reports, () => this.nativeState()); }
      catch (error) {
        this.showRecoveryError('Window monitoring could not start.\n\n' + errorMessage(error));
      }
    }
  }

  receive(text) {
    if (!text.startsWith(heartbeatPrefix)) return false;
    let message;
    try { message = JSON.parse(text.slice(heartbeatPrefix.length)); } catch (_) { return true; }
    if (message?.phase === 'done' || message?.phase === 'waiting-for-paint')
      this.watchdog?.acknowledge(message.id, message.phase);
    return true;
  }

  tick() {
    // Once shutdown is requested, the independent watchdog must be able to
    // detect a stuck shutdown even if GTK timers keep dispatching.
    if (this.restartRequested) return;
    try { this.hostWatchdog?.tick(); }
    catch (error) {
      // A stale heartbeat would make the helper restart a responsive host.
      // Retire it before presenting the error and keep GTK's timer running.
      const helper = this.hostWatchdog;
      this.hostWatchdog = null;
      helper.close();
      this.showRecoveryError('Window monitoring stopped.\n\n' + errorMessage(error));
      return;
    }
    if (!this.app.recoverWebView || this.recoveryStopped) return;
    const now = performance.now();
    // A suspended GTK loop cannot deliver the page-ready or responsive signal.
    // Give it a dispatch window on resume, as we do for the JavaScript probe.
    if (now - this.lastRecoveryTick >= 30000) {
      if (this.recovering) this.restoringAt = now;
      if (this.hang) this.hangAt = now;
    }
    this.lastRecoveryTick = now;
    if (this.recovering) {
      if (now - this.restoringAt >= 30000) {
        this.restorationFailed('restoration-timeout', 'Replacement page did not restore within 30 seconds');
      }
      return;
    }
    if (this.hang && now - this.hangAt >= 30000) {
      this.recoverHang('WebKit remained unresponsive for 30 seconds');
      return;
    }
    this.watchdog?.tick();
  }

  restorationFailed(kind, reason) {
    if (!this.recovering || this.recoveryStopped || this.restartRequested) return;
    const record = this.capture(kind, reason);
    if (!record) return;
    this.reports.outcome(this.recovering, 'restoration-failed');
    this.recovering = null;
    this.restart(record);
  }

  restart(record) {
    if (!this.app.reloadMonitor) return this.stopRecovery(record, 'restart-not-enabled');
    if (this.restartRequested) return;
    const count = this.hostWatchdog?.config.restarts || 0;
    if (count >= 3) return this.stopRecovery(record, 'restart-budget-exhausted');
    this.app.libc.setenv('NICOTINE_WATCHDOG_RESTARTS', String(count + 1), 1);
    this.reports.outcome(record, 'restarting-application');
    this.restartRequested = true;
    this.app.reloadMonitor.requested = true;
    this.app.closeForReload();
  }

  stopRecovery(record, state) {
    this.reports.outcome(record, state);
    this.showRecoveryError(`Automatic recovery could not restore the window.

Diagnostic report: ${record.path}`);
  }

  showRecoveryError(message) {
    if (this.recoveryStopped || this.restartRequested) return;
    this.recoveryStopped = true;
    const app = this.app;
    new ErrorWindow(app.adapter, app.title, message).show(app);
  }

  probeTimedOut(pending) {
    // The window can lose focus after the probe is sent. WebKit may then
    // suspend animation frames even though the page already answered in JS.
    if (pending.waitingFor === 'paint' && !Native.library('libgtk-3.so.0').gtk_window_is_active(this.app.window)) {
      this.watchdog.reset();
      return;
    }
    this.recoverHang(`Missing ${pending.waitingFor} heartbeat for 30 seconds`, pending);
  }

  recoverHang(reason, pending) {
    const record = this.hang || this.capture('unresponsive', reason);
    if (!record) return;
    if (pending) record.report.probe = {
      id: pending.id, waitingFor: pending.waitingFor,
      elapsedMilliseconds: performance.now() - pending.started,
    };
    this.reports.outcome(record, 'terminating-unresponsive-renderer');
    this.hang = null;
    // The existing termination handler captures termination evidence and reloads
    // from native-owned state. Other Relay viewer windows remain connected.
    this.webkit.void.webkit_web_view_terminate_web_process(this.web);
  }

  close() { this.hostWatchdog?.close(); }

  nativeState() {
    const w = this.webkit, pid = this.reports.pid;
    // /proc files report length zero; read the stream instead of seeking to
    // determine its size. An exited child's missing entry is recorded as null.
    const read = path => this.app.readText(path) || null;
    const children = (read(`/proc/self/task/${pid}/children`) || '').trim().split(/\s+/).filter(Boolean);
    const environment = {};
    for (const name of ['GDK_BACKEND', 'WEBKIT_DISABLE_COMPOSITING_MODE', 'WEBKIT_FORCE_DMABUF_RENDERER',
      'WEBKIT_DMABUF_RENDERER_FORCE_SHM', 'WEBKIT_DMABUF_RENDERER_DISABLE_GBM']) environment[name] = this.app.environment(name);
    return {
      version: [w.webkit_get_major_version(), w.webkit_get_minor_version(), w.webkit_get_micro_version()].join('.'),
      kernel: read('/proc/sys/kernel/osrelease')?.trim(), os: read('/etc/os-release'),
      nvidia: read('/proc/driver/nvidia/version'), environment,
      accelerationPolicy: w.webkit_settings_get_hardware_acceleration_policy(w.ptr.webkit_web_view_get_settings(this.web)),
      children: children.map(id => ({pid: Number(id), name: read(`/proc/${id}/comm`)?.trim(),
        status: read(`/proc/${id}/status`)?.split('\n').filter(line => /^(State|VmRSS|VmSize|Threads):/.test(line))})),
      stack: 'Not captured; consult the OS crash report or a debugger.',
      memoryDump: 'Not captured.',
    };
  }

  capture(kind, reason) {
    try {
      return this.reports.capture({engine: 'WebKitGTK', kind, reason, native: this.nativeState()});
    } catch (error) {
      // A failed disk write prevents recovery; it must not kill other windows
      // along with the renderer whose evidence we could not save.
      const message = 'Window diagnostics could not be saved: ' + error.message;
      console.error(message);
      if (this.app.recoverWebView) this.showRecoveryError(reason + '\n\n' + message);
      return null;
    }
  }

  terminated(reason) {
    const record = this.capture('terminated', ['crashed', 'memory-limit', 'api-request'][reason] || String(reason));
    if (!record) return;
    if (this.hang) { this.reports.outcome(this.hang, 'renderer-terminated'); this.hang = null; }
    // Termination notifications can still arrive after the recovery dialog
    // opens or while the application is shutting down for a restart.
    if (this.recoveryStopped || this.restartRequested) {
      this.reports.outcome(record, this.restartRequested ? 'restart-already-requested' : 'recovery-stopped');
      return;
    }
    if (this.recovering) {
      this.reports.outcome(this.recovering, 'restoration-failed');
      this.reports.outcome(record, 'not-reloaded-during-restoration');
      this.recovering = null;
      this.restart(record);
      return;
    }
    if (!this.app.recoverWebView) { this.reports.outcome(record, 'recovery-not-enabled'); return; }
    const now = performance.now();
    this.recoveryTimes = this.recoveryTimes.filter(time => now - time < 120000);
    if (this.recoveryTimes.length >= 3) {
      this.stopRecovery(record, 'renderer-recovery-budget-exhausted');
      return;
    }
    this.recoveryTimes.push(now);
    this.reports.outcome(record, 'reloading');
    this.recovering = record;
    this.restoringAt = performance.now();
    this.watchdog?.reset();
    try { this.loadPage(); }
    catch (error) { this.restorationFailed('restoration-failed', 'Replacement page could not load: ' + errorMessage(error)); }
  }
}
