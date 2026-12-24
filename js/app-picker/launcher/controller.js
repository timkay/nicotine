import { prepareBundleLauncher } from '../../nicotine/launch-runtime.js';
import { File } from '../../nicotine/file.js';
import { Storage } from '../../nicotine/storage.js';
import { DEFAULT_CATALOG, MAX_CATALOG, MAX_DOWNLOAD, catalogURL, catalogApps, listedApp } from '../../app-catalog/catalog.js';
import { sha256 } from '../../nicotine/hash.js';
import {Adapter as FileIdentity} from '../../nicotine/reload/adapter.js';
import {findBuildDirectory, localApplicationPath} from '../../nicotine/local-apps.js';
import {base64, decodeBase64Quartets} from '../../base64.js';
import {DockRegistry} from '../../nicotine/dock/registry.js';
import {WindowProcess} from '../../nicotine/window-process/adapter.js';
import {bundleDirectory, bundleFile} from '../../nicotine/bundle-identity.js';

export class LauncherController {
  constructor(host) {
    this.host = host;
    this.adapter = host.adapter;
    this.preferences = host.preferences;
    this.apps = [];
    this.sequence = 0;
    this.request = null;
  }
  persist() { this.host.persist(); }
  send(message) { this.host.send(message); }
  initialize() {
    if (!this.adapter.embedded) {
      this.localFiles = new FileIdentity();
      try { this.buildDirectory = this.developmentDirectory(this.preferences.developmentRoot); }
      catch (_) { /* A removed checkout falls back to executable-based discovery. */ }
      if (!this.buildDirectory) {
        this.buildDirectory = findBuildDirectory(nicotine.executable, nicotine.platform, path => this.localFiles.fingerprint(path) !== null);
      }
    }
    this.useBuild = !!this.buildDirectory && this.preferences.build !== false;
    this.storage = new Storage();
    try { this.catalog = catalogURL(this.preferences.catalog || DEFAULT_CATALOG); }
    catch (_) { this.catalog = DEFAULT_CATALOG; }
    const history = this.preferences.history;
    this.history = Array.isArray(history) ? history.filter(app => listedApp(app) &&
      typeof app.title === 'string' && typeof app.sha256 === 'string' && /^[a-f0-9]{64}$/.test(app.sha256)).slice(0, 40) : [];
  }
  developmentDirectory(root) {
    if (typeof root !== 'string' || !root.trim() || root.includes('\0'))
      throw Error('Choose a Nicotine development folder.');
    const directory = root.trim().replaceAll('\\', '/').replace(/\/+$/, '') + '/build/' + nicotine.platform;
    if (this.localFiles.fingerprint(directory) === null)
      throw Error('The selected folder has no builds for this operating system.');
    return directory;
  }
  fetch(kind, url, app = null, openId = null) {
    const token = ++this.sequence;
    this.request = {token, kind, app, openId};
    try {
      this.send({status:''});
      this.host.download({token, kind, url, base:this.catalog, bytes:kind === 'catalog' ? MAX_CATALOG : app.bytes});
    } catch (error) {
      this.request = null;
      throw error;
    }
  }
  cancelDownload() {
    if (!this.request) return;
    this.request = null;
    this.host.download(null);
  }
  refresh(openId = null) {
    this.recent = false;
    if (this.useBuild) {
      this.cancelDownload();
      this.apps = this.localApps();
      this.send({apps:this.apps, status:'', localBuild:{enabled:true}});
      if (openId) {
        const app = this.apps.find(app => app.id === openId);
        if (!app) throw Error('This app has no local build.');
        this.launchDesktop([app.path]);
      }
      return;
    }
    this.fetch('catalog', this.catalog, null, openId);
  }
  localApps() {
    const apps = [];
    this.buildProcess ??= new WindowProcess();
    for (const name of this.buildProcess.list(this.buildDirectory)) {
      const match = nicotine.platform === 'macos' ? /^([a-z0-9-]+)\.app$/i.exec(name)
        : nicotine.platform === 'windows' ? /^([a-z0-9-]+)\.exe$/.exec(name) : /^([a-z0-9][a-z0-9-]*)$/.exec(name);
      if (!match || match[1].toLowerCase() === 'launcher') continue;
      try {
        const root = this.buildDirectory + '/' + name;
        let archive = root;
        let directory = nicotine.platform === 'macos'
          ? JSON.parse(File.open(root + '/Contents/Resources/resource.json').text()) : bundleDirectory(archive);
        if (!directory && nicotine.platform !== 'macos') directory = bundleDirectory(archive += '.nic');
        const metadata = directory?.components?.[directory.entry.replace(/[^/]+$/, 'resource.json')];
        if (!metadata?.platforms?.includes(nicotine.platform) || metadata.interface === 'console' || metadata.interface === 'deferred') continue;
        const id = match[1].toLowerCase();
        const path = localApplicationPath(this.buildDirectory, id, metadata, nicotine.platform);
        if (this.localFiles.fingerprint(path) === null) continue;
        if (nicotine.platform === 'macos') {
          archive = root + '/Contents/Resources/' + metadata.title + '.nic';
          if (this.localFiles.fingerprint(archive) === null) continue;
        }
        let icon = '';
        try { icon = 'data:image/png;base64,' + base64(bundleFile(archive, directory.icon)); } catch (_) {}
        apps.push({id, title:metadata.title, description:metadata.description || '', version:metadata.version, icon, path});
      } catch (_) { /* Incomplete local builds are omitted until a refresh. */ }
    }
    return apps.sort((a, b) => a.title.localeCompare(b.title));
  }
  cachedPath(app) {
    const path = this.storage.userDirectory() + '/downloads/' + app.sha256;
    if (this.adapter.embedded) return path + '.nic';
    const name = nicotine.platform === 'windows' ? 'nicotine.exe.nic' : 'nicotine.nic';
    return path + '/' + name;
  }
  cached(app) {
    try { return sha256(File.open(this.cachedPath(app)).bytes(MAX_DOWNLOAD)) === app.sha256; }
    catch (_) { return false; }
  }
  openCatalogApp(app, downloaded = false) {
    // The archive may already be cached even if saving its history entry failed.
    if (downloaded || !this.history.some(item => item.id === app.id && item.sha256 === app.sha256)) {
      const history = [app, ...this.history.filter(item => item.id !== app.id)].slice(0, 40);
      const previous = this.preferences.history;
      this.preferences.history = history;
      try { this.persist(); }
      catch (error) {
        if (previous === undefined) delete this.preferences.history;
        else this.preferences.history = previous;
        throw error;
      }
      this.history = history;
    }
    this.openApp(app);
  }
  launchDesktop(command) {
    this.adapter.launch(command);
    try {
      this.dockRegistry ??= new DockRegistry();
      this.dockRegistry.requestLaunch(command);
    } catch (error) {
      throw Error('App launch succeeded, but Dock could not be notified: ' + error.message);
    }
  }
  openApp(app) {
    if (this.adapter.embedded) {
      this.adapter.openBundle(this.cachedPath(app), app);
      this.send({status:'Opening ' + app.title + '…'});
      return;
    }
    this.bundleCommand ??= prepareBundleLauncher(this.storage);
    this.launchDesktop(this.bundleCommand(this.cachedPath(app)));
    this.send({status:''});
  }
  receiveDownload(message) {
    const request = this.request;
    if (!request || message.token !== request.token) return;
    if (message.action === 'download-error') {
      this.request = null;
      throw Error(message.error + ' Previously downloaded apps are available in Recent downloads.');
    }
    if (request.kind === 'catalog') {
      if (message.action !== 'catalog-result') throw Error('Unexpected catalog response');
      const apps = catalogApps(message.text, nicotine.platform);
      this.apps = apps; this.request = null;
      this.send({apps, status:apps.length ? '' : 'No apps are available for this platform.'});
      if (request.openId) {
        const app = apps.find(app => app.id === request.openId);
        if (!app) throw Error('This app is no longer in the catalog.');
        if (this.cached(app)) this.openCatalogApp(app);
        else this.fetch('bundle', this.adapter.embedded ? app.sourceURL || app.url : app.url, app);
      }
      return;
    }
    if (message.action === 'download-chunk') {
      const text = message.data;
      if (typeof text !== 'string' || text.length > 65536 || text.length % 4 ||
          !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) throw Error('Invalid download chunk');
      const chunk = decodeBase64Quartets(text);
      const offset = request.received ?? 0;
      if (chunk.length > request.app.bytes - offset) throw Error('Download exceeds catalog size');
      request.bytes ??= new Uint8Array(request.app.bytes);
      request.bytes.set(chunk, offset);
      request.received = offset + chunk.length;
    } else if (message.action === 'download-complete') {
      if (request.received !== request.app.bytes || sha256(request.bytes.buffer) !== request.app.sha256) throw Error('Downloaded app does not match the catalog hash');
      this.adapter.verifyDownload?.(request.bytes.buffer, request.app);
      this.storage.write(this.cachedPath(request.app), request.bytes.buffer);
      this.request = null;
      this.openCatalogApp(request.app, true);
    }
  }
  handleMessage(text) {
    let message;
    try {
      // Even malformed catalog text must reach its request handler so polling can
      // resume. The outer JSON can encode each control byte as six characters.
      if (typeof text !== 'string' || text.length > 6 * MAX_CATALOG + 128) throw Error('Invalid launcher message');
      message = JSON.parse(text);
      if (this.host.handlePicker(message)) return;
      if (message.action === 'ready') {
        this.send({settings:this.host.settings(),catalogURL:this.catalog,
          ...(!this.adapter.embedded ? {localBuild:{enabled:this.useBuild, available:!!this.buildDirectory,
            root:this.preferences.developmentRoot || ''}} : {})}); this.refresh();
      } else if (message.action === 'development-folder' && !this.adapter.embedded) {
        const directory = this.developmentDirectory(message.path);
        this.buildDirectory = directory;
        this.preferences.developmentRoot = message.path.trim();
        this.preferences.build = this.useBuild = true;
        this.persist();
        this.send({localBuild:{enabled:true, available:true, root:this.preferences.developmentRoot}});
        this.refresh();
      } else if (message.action === 'build' && this.buildDirectory) {
        this.preferences.build = this.useBuild = message.enabled === true;
        this.persist(); this.refresh();
      } else if (message.action === 'refresh') this.refresh();
      else if (message.action === 'poll') { if (!this.request && !this.recent) this.refresh(); }
      else if (message.action === 'open') {
        if (this.request?.openId === message.id || this.request?.app?.id === message.id) return;
        if (this.recent) {
          const app = this.history.find(app => app.id === message.id);
          if (!app || !this.cached(app)) throw Error('Downloaded copy is missing or damaged. Refresh Apps to download it again.');
          this.openApp(app);
        } else this.refresh(message.id);
      } else if (message.action === 'recent') {
        this.cancelDownload(); this.recent = true;
        this.send({apps:this.history,status:'Downloaded copies — Refresh Apps to return to the latest catalog.'});
      } else if (message.action === 'catalog-url') {
        this.catalog = catalogURL(message.url.trim());
        this.preferences.catalog = this.catalog; this.persist();
        this.send({catalogURL:this.catalog}); this.refresh();
      } else this.receiveDownload(message);
    } catch (error) {
      if (this.request && message?.token === this.request.token) this.cancelDownload();
      this.send({error:String(error.message || error)});
    }
  }
}
