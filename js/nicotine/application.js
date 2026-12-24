import { errorDescription } from './error-description.js';
import { applicationArguments, routedArguments } from './application-context.js';
import { runtimeVersion } from './runtime-version.js';
import { parseArguments } from '../command-line/arguments.js';
import { background, shouldBackground } from './background/background.js';
import { appVersion, appMetadata } from './app-version.js';
import { privacyPolicy } from './app-links.js';
import { LaunchHealth, defaultLaunchSuccess } from './launch-health.js';
import { updateLaunch } from './updates/launch.js';

// Shared application identity and helpers; no window or display dependency.
export class Application {
  constructor({adapter, id, title = id, preferences = adapter?.preferences || {}}) {
    this.adapter = adapter;
    this.id = id;
    this.title = title;
    this.preferences = preferences;
    this.interface = 'console';
  }

  get argumentDefinitions() {
    return {
      bg: {help: 'Run in the background', background: true},
      fg: {help: 'Run in the foreground', background: false},
    };
  }

  get backgroundByDefault() { return shouldBackground(this.interface === 'gui'); }

  get noninteractive() { return this.arguments().events.some(event => event.option.foreground); }

  get argumentPolicy() { return {unknown: true}; }

  get version() { return appVersion(); }
  get metadata() { return appMetadata(); }
  get privacyPolicyURL() { return privacyPolicy(this.metadata); }
  get aboutText() {
    return `${this.title}\nNicotine v${runtimeVersion} · App v${this.version}` +
      (this.privacyPolicyURL ? '\nPrivacy Policy: ' + this.privacyPolicyURL : '');
  }

  invocationArguments(args) { return args; }

  arguments(args = applicationArguments()) {
    if (!this.parsedArguments || this.parsedArguments.source !== args) {
      this.parsedArguments = {source: args, ...parseArguments(args, this.argumentDefinitions, this.argumentPolicy)};
    }
    return this.parsedArguments;
  }

  get options() { return this.arguments().values; }
  get operands() { return this.arguments().operands; }

  prepareArguments(args = applicationArguments()) {
    const parsed = this.arguments(args);
    // Parse everything before invoking actions. In particular, --help does not
    // spawn a background child, and an overridden --bg has no default effect.
    const help = parsed.events.find(event => event.option.name === 'help' && event.option.action);
    const events = help ? [help] : new Map(parsed.events.map(event => [event.option.name, event])).values();
    for (const {option, value} of events) {
      if (option.action?.call(this, value, parsed, args) === false) return false;
    }
    const modes = parsed.events.filter(event => typeof event.option.background === 'boolean');
    const noninteractive = parsed.events.some(event => event.option.foreground);
    const detach = modes.at(-1)?.option.background ??
      (nicotine.backgrounded || (this.backgroundByDefault && !noninteractive));
    if (detach) {
      const forwarded = this.invocationArguments(args.flatMap((argument, index) => {
        const removed = modes.filter(event => event.first === index);
        if (!removed.length) return [argument];
        if (argument.startsWith('--')) return [];
        const kept = [...argument].filter((_, position) => !removed.some(event => event.shortIndex === position)).join('');
        return kept === '-' ? [] : [kept];
      }));
      nicotine.args.splice(0, nicotine.args.length, ...routedArguments(forwarded));
      background(forwarded, this.interface === 'gui');
    }
    // A desktop-launched GUI stays attached to its original process without
    // asking Windows to attach or allocate a console.
    const desktopGui = this.interface === 'gui' && !noninteractive && !this.backgroundByDefault;
    nicotine.startup(this.interface === 'gui' && (detach || desktopGui) ? 'gui' : 'console');
    return true;
  }

  isLaunchSuccessful(context) { return defaultLaunchSuccess(context); }

  beginLaunch() {
    if (this.updateOwner && this.updateOwner !== this) return;
    if (updateLaunch.success) this.launchHealth ??= new LaunchHealth(this);
  }

  pollLaunchSuccess() { this.launchHealth?.poll(); }
  finishLaunch(exitCode = 0) { this.launchHealth?.poll(true, exitCode); }
  failLaunch() { if (this.launchHealth) this.launchHealth.failed = true; }
  start() {
    const finish = status => {
      this.finishLaunch(status ?? 0);
      return status;
    };
    const fail = error => {
      this.logDiagnostic?.('fatal', {message: errorDescription(error).slice(0, 4000)});
      this.failLaunch();
      throw error;
    };
    try {
      if (!this.prepareArguments()) { this.cancelLaunch?.(); return; }
      this.installApplicationLog?.();
      this.beginLaunch();
      const result = this.run(this.arguments().remaining);
      if (result?.then) return Promise.resolve(result).then(finish).catch(fail);
      return finish(result);
    } catch (error) {
      return fail(error);
    }
  }

  bindHandlers(...names) {
    for (const name of names) {
      if (typeof this[name] === 'function') this[name] = this[name].bind(this);
    }
  }

  check(condition, message) {
    if (!condition) throw new Error(message);
  }
}
