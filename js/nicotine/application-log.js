import { errorDescription } from './error-description.js';
import { BoundedLog } from './bounded-log.js';
import { Storage } from './storage.js';
import { SettingsStore } from './settings/store.js';
import { loggingCategories } from './settings/logging-categories.js';

let installed = false;

// Preserve terminal output while retaining diagnostics for Finder/desktop launches.
export function installApplicationLog(app) {
  if (installed || app.interface !== 'gui') return;
  const originalError = console.error.bind(console);
  try {
    const storage = new Storage();
    const settings = new SettingsStore();
    let nextPoll = 0, detailed = false;
    let categorySettings = {};
    const categories = loggingCategories(app.metadata);
    app.debuggingEnabled = category => {
      if (Date.now() >= nextPoll) {
        const snapshot = settings.read();
        categorySettings = snapshot.debugging?.categories?.[app.id] || {};
        detailed = settings.debugging(app.id, snapshot).enabled &&
          (!categories.length || categories.some(item => categorySettings[item.id] !== false));
        nextPoll = Date.now() + 1000;
      }
      return detailed && (!category || categorySettings[category] !== false);
    };
    const log = new BoundedLog(`${storage.userDirectory()}/${app.id}/application.log`, 1048576);
    app.applicationLog = log;
    let failed = false;
    app.logDiagnostic = (event, details = {}) => {
      try { log.append({time: new Date().toISOString(), event, ...details}); }
      catch (error) {
        if (!failed) originalError('Application logging failed: ' + error.message);
        failed = true;
      }
    };
    app.logDebug = (event, details = {}) => {
      if (app.debuggingEnabled()) app.logDiagnostic(event, details);
    };
    // Native console methods are immutable. Replace the JS-facing object,
    // retaining their original bound functions instead of assigning to them.
    const loggingConsole = {...console};
    for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
      if (typeof console[level] !== 'function') continue;
      const original = console[level].bind(console);
      loggingConsole[level] = (...args) => {
        original(...args);
        if (level === 'debug' && !app.debuggingEnabled()) return;
        const message = args.map(value => {
          try { return value instanceof Error ? errorDescription(value) : String(value); }
          catch (_) { return '[unprintable]'; }
        }).join(' ').slice(0, 4000);
        app.logDiagnostic('console', {level, message});
      };
    }
    globalThis.console = loggingConsole;
    installed = true;
    app.logDiagnostic('start', {app: app.id, version: app.version, platform: nicotine.platform});
  } catch (error) { originalError('Cannot initialize application log: ' + error.message); }
}
