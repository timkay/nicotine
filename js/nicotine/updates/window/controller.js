import { runtimeVersion } from '../../runtime-version.js';
import { UpdateStore } from '../store.js';
import { UpdateProcess } from '../process.js';
import { checkInterval, updateCatalog, newerFullApp, validAndroidWebsiteURL, validStoreURL } from '../policy.js';
import { compareVersions } from '../../version.js';
import { updateMenuItems } from '../menu-state.js';
import { fullApp } from '../full-app.js';
import { newerPackage } from '../policy-windows.js';
import { openURL } from '../../open-url.js';
import { desktopStoreChannel } from '../desktop-store.js';
import { mobileChannel } from '../channel/channel.js';
import { profileUUID } from '../../window-state.js';

// Window owns one controller. Network activity is isolated from its event loop;
// a user action starts any package download and installation.
export class AppUpdates {
  constructor(app) {
    this.app = app;
    this.store = new UpdateStore();
    this.process = new UpdateProcess();
    this.storeChannel = ['android','ios'].includes(nicotine.platform) ? mobileChannel() :
      desktopStoreChannel ? {channel:desktopStoreChannel} : null;
    this.nextCheck = 0;
    this.ready = null;
  }

  poll() {
    if (this.settingsToDismiss) {
      // A staged package can launch from inside the Settings button callback.
      // Let that callback return before releasing its AppKit or WebKit controls.
      const settings = this.settingsToDismiss;
      this.settingsToDismiss = null;
      settings.close();
    }
    this.process.poll();
    this.updateCheck?.poll();
    if (this.updateCheck?.done) {
      // A Play offer belongs to the current installation and account. Never
      // restore it from the website or a previous launch's availability file.
      this.playOffer = this.updateCheck.playOffer;
      this.checkError = this.updateCheck.resultError?.message || '';
      this.updateCheck = null;
      this.backgroundCheck = false;
      this.checkStarted = 0;
    }
    if (this.fullToken) {
      try { this.pollFullUpdate(); }
      catch (error) {
        this.actionError = error.message;
        this.store.write('full-commit-' + this.fullToken, null);
        this.store.write('full-failed', {sha256:this.fullRelease?.sha256,error:error.message});
        this.app.settingsAppSession?.cancelUpdate(this.app);
        this.fullToken = null;
        this.restart = this.fullRestart = false;
      }
      if (this.restart) return;
    }
    const now = Date.now();
    if (now < (this.nextPoll || 0)) return;
    this.nextPoll = now + 1000;
    const frequency = this.store.globalSettings.value.updateFrequency;
    if (this.frequency !== frequency) {
      this.frequency = frequency;
      this.nextCheck = 0;
    }
    const automatic = this.store.automatic;
    if (automatic && this.automatic === false) this.nextCheck = 0;
    this.automatic = automatic;
    if (automatic && now >= this.nextCheck && !this.checkStarted && !this.checking) {
      this.nextCheck = now + checkInterval(frequency);
      this.check(false);
    }
    // Read the result after observing the exit so a final write takes priority.
    const workerExited = this.checkStarted && this.operationToken && this.process.workerExited(this.operationToken);
    const available = this.store.read('available');
    const result = this.store.read(this.operationToken ? 'result-' + this.operationToken : 'result');
    const freshForcedRelease = this.forceRequested && available?.checked >= this.forceStarted;
    // Source-only bundles are not activated; full application updates remain available.
    this.available = null;
    const fullAvailable = this.store.read('full-available');
    const fullRelease = fullAvailable?.release;
    const storeInstallation = ['microsoft-store', 'apple-app-store', 'google-play'].includes(this.storeChannel?.channel);
    if (!storeInstallation && (fullRelease?.kind === 'full' && fullApp &&
        newerFullApp(fullRelease.version, fullRelease.runtimeVersion, this.store.metadata.version, runtimeVersion) ||
        fullRelease?.kind === 'msix' && fullApp?.installed &&
        newerPackage(fullRelease.packageVersion, fullApp.installed.version) ||
        fullRelease?.kind === 'pkg' && nicotine.platform === 'macos' && fullApp &&
        compareVersions(fullRelease.version, this.store.metadata.version) === 1) &&
        [0, 1].includes(compareVersions(fullRelease.version, this.store.metadata.version))) this.available = fullRelease;
    const storeChannel = this.storeChannel;
    if (storeChannel?.channel === 'google-play') {
      if (this.playOffer?.packageName === storeChannel.packageName &&
          validStoreURL('google-play', this.playOffer.url, storeChannel.packageName))
        this.available = this.playOffer;
    } else if (available?.release?.kind === 'store' && storeChannel?.channel === available.release.channel &&
        validStoreURL(available.release.channel, available.release.url, available.release.packageName) &&
        compareVersions(available.release.version, this.store.metadata.version) === 1)
      this.available = available.release;
    if (nicotine.platform === 'android' && storeChannel?.channel === 'android-direct' &&
        validAndroidWebsiteURL(available?.release, storeChannel.packageName, updateCatalog(this.store.metadata)) &&
        compareVersions(available.release.version, this.store.metadata.version) === 1)
      this.available = available.release;
    const availableHash = this.available?.sha256 || null;
    if (!availableHash) this.updateChanged = false;
    const staged = availableHash ? this.store.read('full-ready') : null;
    const stagedSequence = staged?.sha256 === availableHash ? staged.sequence : undefined;
    const packageRevision = stagedSequence ?? (result?.downloaded === availableHash ? result.finished : undefined);
    if (availableHash !== this.checkedHash || packageRevision !== this.checkedPackageRevision) {
      this.ready = availableHash && this.verifyAvailable(this.available) ? this.available : null;
      this.checkedHash = availableHash;
      this.checkedPackageRevision = packageRevision;
    }
    if (this.checkStarted && !this.backgroundCheck && result?.finished >= this.checkStarted) {
      this.checkStarted = 0;
      if (this.operationToken) {
        if (result.error) this.actionError = result.error;
        this.store.endOperation(this.operationToken);
      }
      this.operationToken = null;
    }
    if (this.checkStarted && (workerExited || now - this.checkStarted > 70000)) {
      this.checkStarted = 0;
      this.backgroundCheck = false;
      this.checkGeneration = (this.checkGeneration || 0) + 1;
      this.updateCheck?.cancel();
      this.updateCheck = null;
      this.applyWhenReady = false;
      this.forceRequested = false;
      this.ready = null;
      if (this.operationToken) this.store.endOperation(this.operationToken);
      this.operationToken = null;
      if (workerExited) this.actionError = 'Update worker exited before reporting a result. Try the update again.';
      else this.store.write('result', {finished: now, error: 'Update check timed out. Try Check for updates again.'});
    }
    if (this.applyWhenReady && !this.checkStarted && !this.checking) {
      const downloaded = result?.finished >= this.applyStarted && !result.error && result.downloaded;
      this.updateChanged = !!(downloaded && availableHash &&
        (downloaded !== availableHash || (!this.forceRequested && availableHash !== this.confirmedHash)));
      const successful = downloaded && !this.updateChanged && downloaded === this.ready?.sha256 &&
        (!this.forceRequested || freshForcedRelease ||
          ['full','msix'].includes(this.ready?.kind) && fullAvailable.checked >= this.forceStarted);
      this.applyWhenReady = false;
      if (successful && this.ready) this.action('update-now');
      else {
        this.forceRequested = false;
        // A verified replacement can be reused only after another click.
        if (!this.updateChanged || downloaded !== this.ready?.sha256) {
          this.ready = null;
          this.checkedHash = null;
        }
      }
    }
    this.publishMenu();
    const presentation = JSON.stringify(this.items);
    if (presentation !== this.presentation) {
      this.presentation = presentation;
      this.app.refreshUpdateMenu?.();
      this.app.setUpdateAttention?.(this.items[0]);
      this.app.requestDraw?.();
    }
  }
  verifyAvailable(release) {
    return ['full','msix','pkg'].includes(release.kind) ? fullApp && new fullApp.FullAppStore(this.store).verify(release) : false;
  }
  pollFullUpdate() {
    const status = this.store.read('full-status-' + this.fullToken);
    if (status?.status === 'failed' || (!this.awaitingReload && Date.now() - this.fullStarted > 30000)) {
      this.actionError = status?.error || 'Settings updater did not become ready; the app is still running.';
      this.store.write('full-failed', {sha256:this.fullRelease?.sha256,error:this.actionError});
      this.app.settingsAppSession?.cancelUpdate(this.app);
      this.awaitingReload = false;
      this.fullToken = null;
      this.publishMenu();
      return;
    }
    if (this.awaitingReload) {
      if (status?.status === 'installed' && this.app.reloadMonitor.rejected && this.app.reloadMonitor.rejected === this.app.reloadMonitor.snapshot())
        this.store.write('full-reload-rejected-' + this.fullToken, true);
      return;
    }
    if (status?.status !== 'ready' || !this.process.alive(status.worker)) return;
    this.app.save?.();
    const session = this.app.settingsAppSession?.beginUpdate(this.app, this.fullRelease?.kind === 'msix') || null;
    if (this.fullRelease.kind === 'full') {
      if (!this.app.reloadMonitor) throw Error('This window cannot reload its installed executable');
      this.awaitingReload = true;
      this.reloadSession = session;
    }
    this.store.write('full-commit-' + this.fullToken, {session});
    if (this.awaitingReload) return;
    this.fullRestart = true;
    this.restart = true;
    this.app.quit();
  }

  prepareReload() {
    if (!this.awaitingReload) return;
    this.store.storage.setEnvironment('NICOTINE_FULL_UPDATE', this.fullToken);
    if (this.reloadSession)
      this.store.storage.setEnvironment('NICOTINE_SETTINGS_RESUME', JSON.stringify(this.reloadSession));
    this.store.write('full-reloading-' + this.fullToken, true);
  }

  // The main WebView subscribes once after loading its menu. Reloading the
  // document requests a fresh snapshot; ordinary polling sends only changes.
  publishMenu(subscribe = false) {
    if (subscribe) this.menuSubscribed = true;
    if (!this.menuSubscribed || !this.app.evaluate) return;
    const state = JSON.stringify(this.state);
    if (!subscribe && state === this.menuState) return;
    this.menuState = state;
    this.app.evaluate('window.nicotineApplyUpdates?.(' + state + ');');
  }

  get state() {
    const result = this.store.read('result');
    const fullFailure = this.store.read('full-failed');
    const deferred = this.store.read('msix-deferred');
    const packageFailure = deferred && this.store.read('full-status-' + deferred.token);
    const changed = this.updateChanged && this.available
      ? 'Update changed to v' + this.available.version + '. Click Update again.' : '';
    return {followGlobal: this.store.followGlobal, automatic: this.store.automatic, prompt: this.store.prompt,
      installed: this.store.metadata.version, distribution: this.store.metadata.title, runtime: runtimeVersion, lastChecked: result?.finished || 0,
      source: this.storeChannel?.url || updateCatalog(this.store.metadata),
      playBuild: this.storeChannel?.channel === 'google-play',
      version: this.available?.version || '', nextLaunch: nicotine.platform === 'ios',
      ready: !!this.ready, busy: !!this.checkStarted || !!this.checking || !!this.restart || !!this.fullToken,
      updateKind:this.available?.kind || 'bundle', nextRuntime:this.available?.runtimeVersion || '',
      error: this.actionError || changed || this.checkError || (packageFailure?.status === 'failed' ? packageFailure.error : '') || (fullFailure?.sha256 === this.available?.sha256 ? fullFailure?.error : '') ||
        result?.error || '',
      menu:updateMenuItems({ready:!!this.ready,version:this.available?.version,nextLaunch:nicotine.platform === 'ios'})[0]};
  }

  get items() {
    return updateMenuItems(this.state);
  }

  check(requested, force = false, reinstall = false) {
    if (this.checkStarted || this.checking) return;
    this.checkError = '';
    if (!requested || !this.process.desktop) {
      this.checkStarted = Date.now();
      this.backgroundCheck = true;
      const generation = this.checkGeneration = (this.checkGeneration || 0) + 1;
      const failed = error => {
        if (this.closed || generation !== this.checkGeneration) return;
        this.playOffer = null;
        this.backgroundCheck = false;
        this.checkStarted = 0;
        try { this.store.write('result', {finished:Date.now(),error:error.message}); }
        catch (resultError) { this.checkError = resultError.message; }
      };
      import('./check.js').then(({UpdateCheck}) => {
        if (this.closed || generation !== this.checkGeneration) return;
        try { this.updateCheck = new UpdateCheck(this.store, this.storeChannel); }
        catch (error) { failed(error); }
      }, failed);
    } else {
      this.checkStarted = Date.now();
      try {
        this.operationToken = profileUUID();
        this.store.beginOperation(this.operationToken, this.process.identity());
        this.process.spawn(reinstall ? 'reinstall' : requested ? 'download' : force ? 'refresh' : 'check', this.operationToken);
      }
      catch (error) {
        this.checkStarted = 0;
        if (this.operationToken) { try { this.store.endOperation(this.operationToken); } catch (_) {} }
        this.operationToken = null;
        this.store.write('result', {finished: Date.now(), error: error.message});
      }
    }
  }

  close() {
    this.closed = true;
    this.checkGeneration = (this.checkGeneration || 0) + 1;
    this.updateCheck?.cancel();
    if (this.operationToken) this.store.endOperation(this.operationToken);
  }

  action(action) {
    if (action !== 'updates') this.actionError = '';
    try { return this.performAction(action); }
    catch (error) {
      if (action === 'update-now') this.restart = false;
      if (action === 'update-anyway' || this.forceRequested) {
        this.forceRequested = false;
        this.applyWhenReady = false;
        this.ready = null;
        this.checkedHash = null;
      }
      this.actionError = error.message;
      this.nextPoll = 0;
      this.publishMenu();
      return true;
    }
  }

  performAction(action) {
    if (action === 'updates') {
      this.app.openUpdatesDialog();
    } else if (action === 'open-settings') {
      this.app.openSettings('updates');
    } else if (action === 'open-source') {
      if (this.storeChannel?.channel === 'google-play') openURL(this.storeChannel.url, this.app);
      else this.app.openUpdateSource();
    } else if (['automatic-global', 'automatic-on', 'automatic-off'].includes(action)) {
      if (action === 'automatic-global') this.store.followGlobal = true;
      else this.store.automatic = action === 'automatic-on';
      this.nextCheck = 0;
    } else if (action === 'follow-global') {
      this.store.followGlobal = !this.store.followGlobal;
      this.nextCheck = 0;
    } else if (action === 'prompt-update') {
      if (!this.store.followGlobal && this.store.automatic) this.store.prompt = !this.store.prompt;
    } else if (action === 'auto-update') {
      if (this.store.followGlobal) return true;
      this.store.automatic = !this.store.automatic;
      if (this.store.automatic) this.check(false);
    } else if (action === 'check-updates') {
      this.check(false, true);
    } else if (action === 'update-anyway') {
      if (this.state.busy) return true;
      this.updateChanged = false;
      this.forceRequested = true;
      this.forceStarted = Date.now();
      this.applyStarted = this.forceStarted;
      this.applyWhenReady = true;
      this.ready = null;
      this.checkedHash = null;
      this.check(true, true, true);
    } else if (action === 'update-now') {
      const channel = this.storeChannel;
      if (channel?.channel === 'google-play') {
        if (!validStoreURL('google-play', channel.url, channel.packageName))
          throw Error('Invalid Google Play listing.');
        openURL(channel.url, this.app);
        return true;
      }
      const state = this.state;
      if (!state.version) return true;
      if (['store','website'].includes(this.available?.kind)) {
        openURL(this.available.url, this.app);
        return true;
      }
      if (this.backgroundCheck) {
        this.checkGeneration = (this.checkGeneration || 0) + 1;
        this.updateCheck?.cancel();
        this.updateCheck = null;
        this.backgroundCheck = false;
        this.checkStarted = 0;
      }
      if (this.state.busy || (state.nextLaunch && state.ready && !this.forceRequested)) return true;
      this.updateChanged = false;
      if (this.ready) {
        if (!this.verifyAvailable(this.ready)) {
          this.ready = null;
          throw Error('The downloaded update is no longer valid. Choose Update to retry.');
        }
        if (this.ready.kind === 'pkg') {
          fullApp.openInstaller(this.store, this.ready);
          this.settingsToDismiss = this.app.settingsWindow;
          this.app.evaluate?.('document.querySelector("dialog#nicotine-updates[open]")?.close();');
          return true;
        }
        if (['full','msix'].includes(this.ready.kind)) {
          this.store.write('full-failed', null);
          this.fullToken = fullApp.requestFullUpdate(this.store, this.process, this.ready);
          this.fullRelease = this.ready;
          this.fullStarted = Date.now();
          return true;
        }
        throw Error('Downloaded source bundle updates are disabled; install a full application update');
      } else {
        this.applyWhenReady = true;
        this.confirmedHash = this.available.sha256;
        this.applyStarted = Date.now();
        this.check(true);
      }
    } else return false;
    this.nextPoll = 0;
    return true;
  }

  // Full-app replacement is owned by the independent updater process.
  launch() {}
}
