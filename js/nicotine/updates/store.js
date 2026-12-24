import { SettingsStore } from '../settings/store.js';
import { UpdateFiles } from './files.js';
export { applicationMetadata } from './files.js';

export class UpdateStore extends UpdateFiles {
  constructor(metadata) {
    super(metadata);
    this.globalSettings = new SettingsStore();
  }
  beginAvailability() {
    return this.storage.withLock(this.root + '/availability.lock', () => {
      const values = [this.read('availability-sequence')?.value,
        this.latestAvailabilitySequence(), this.read('result')?.sequence];
      const value = Math.max(0, ...values.filter(value => Number.isSafeInteger(value) && value >= 0));
      if (value >= Number.MAX_SAFE_INTEGER)
        throw Error('Invalid update check sequence');
      const next = value + 1;
      this.write('availability-sequence', {value:next});
      return next;
    });
  }
  latestAvailabilitySequence() {
    const sequences = [this.read('full-available')?.sequence, this.read('available')?.sequence];
    return Math.max(0, ...sequences.filter(value => Number.isSafeInteger(value) && value >= 0));
  }
  publishAvailability(full, release, checked, sequence) {
    return this.storage.withLock(this.root + '/availability.lock', () => {
      if (this.latestAvailabilitySequence() > sequence) return false;
      this.write('full-available', {release:full, checked, sequence});
      this.write('available', {release, checked, sequence});
      return true;
    });
  }
  publishCheckResult(result, sequence) {
    return this.storage.withLock(this.root + '/availability.lock', () => {
      const previous = this.read('result')?.sequence;
      if (this.latestAvailabilitySequence() > sequence ||
          (Number.isSafeInteger(previous) && previous > sequence)) return false;
      this.write('result', {...result, sequence});
      return true;
    });
  }
  beginOperation(token, owner) {
    this.storage.withLock(this.root + '/operations.lock', () => this.write('result-' + token, {pending:true, owner}));
  }
  finishOperation(token, result, ownerAlive) {
    this.storage.withLock(this.root + '/operations.lock', () => {
      const pending = this.read('result-' + token);
      if (!pending?.pending) return;
      if (typeof pending.owner?.startTime === 'string' && !ownerAlive(pending.owner))
        this.remove('result-' + token);
      else this.write('result-' + token, result);
    });
  }
  endOperation(token) {
    this.storage.withLock(this.root + '/operations.lock', () => this.remove('result-' + token));
  }

  get settings() {
    const saved = this.read('settings');
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  }
  followsGlobal(saved) {
    return typeof saved.followGlobal === 'boolean' ? saved.followGlobal : typeof saved.automatic !== 'boolean';
  }
  get followGlobal() { return this.followsGlobal(this.settings); }
  effectivePreferences(saved) {
    const policy = this.followsGlobal(saved) ? this.globalSettings.value : saved;
    const automatic = policy.automatic !== false;
    return {automatic, prompt:automatic && policy.prompt === true};
  }
  changePreferences(change) {
    this.storage.withLock(this.root + '/settings.lock', () => {
      const saved = this.settings;
      this.write('settings', {...saved, ...change(saved)});
    });
  }
  set followGlobal(value) {
    this.changePreferences(saved => ({...this.effectivePreferences(saved), followGlobal:!!value}));
  }
  get automatic() { return this.effectivePreferences(this.settings).automatic; }
  set automatic(value) {
    this.changePreferences(() => ({automatic:!!value, followGlobal:false}));
  }
  get prompt() { return this.effectivePreferences(this.settings).prompt; }
  set prompt(value) {
    this.changePreferences(saved => ({automatic:this.effectivePreferences(saved).automatic, prompt:!!value, followGlobal:false}));
  }
}
