import {toolbarDocument} from './toolbar/document.js';
import { appHeaderDocument, receiveAppHeaderDrag } from './app-header/header.js';
import { loginStartup as macLoginStartup } from './startup-macos.js';
import { loginStartup as windowsLoginStartup } from './startup-windows.js';
import { ThemeStore } from './theme/store.js';
import { themeDocument } from './theme/webview/document.js';
import { StyledWindow } from './styled-window/window.js';
import { Window } from './window.js';
import { fitVideoFrame } from './video-frame.js';
import { loginStartup as linuxLoginStartup } from './startup-linux.js';
import { startupArguments } from './startup-command.js';
import { titlebarDocument } from './titlebar-menu/document.js';
import { menuDocument } from './menu.js';
import { aboutDocument } from './about.js';
import { BrowserProfile } from './browser-profile.js';
import { updateDocument } from './updates/webview/document.js';
import { Storage } from './storage.js';
import { wide } from './text.js';
import { File } from './file.js';

const engineHTML = '<!doctype html><title>Webview engine test</title><p>Testing WebRTC</p>';
const uiTestHTML = '<!doctype html><style>html,body{margin:0;width:100%;height:100%;background:#203040}video{width:100%;height:100%;display:block}</style><video></video><div data-video-controls style="position:fixed;bottom:0;left:0;width:100%;height:64px"><div style="height:100%"><span style="position:absolute;left:16px;bottom:16px;width:24px;height:24px;background:white"></span></div></div>';
const engineProbe = "JSON.stringify({webrtc:typeof RTCPeerConnection, h264:typeof RTCRtpReceiver !== 'undefined' && RTCRtpReceiver.getCapabilities('video').codecs.some(c=>c.mimeType.toLowerCase()==='video/h264')})";

export class WebViewWindow extends Window {
  loadSettingsPresenter() {
    return typeof this.evaluate === 'function' ? import('./settings/webview/companion.js') : super.loadSettingsPresenter();
  }

  get dockable() { return this.dockingEnabled && this.updateOwner === this && !this.dockHost; }
  receiveAppHeaderDrag(text) { return receiveAppHeaderDrag(this, text); }
  get documentHTML() { return this._documentHTML; }
  set documentHTML(html) {
    if (this.updateOwner === this) html = updateDocument(html);
    if (html !== null) html = themeDocument(html, (this.themeStore ??= new ThemeStore(this.id, this.themes, this.defaultTheme)).value, this.themeStore.settings);
    if (this.styledWindow) html = this.styledWindow.document(html);
    this._documentHTML = titlebarDocument(aboutDocument(menuDocument(toolbarDocument(appHeaderDocument(html)), this.updateOwner?.title || this.title), this.title, this.version, this.privacyPolicyURL), this.decorated, this.separateQuitAction);
  }

  constructor({adapter, id, identifier, title, url, page,
               focusLabel = 'Focus content', chooseLabel = 'Show full page',
               aspectRatio = null, menuTop = 8, controlsMargin = 0, documentHTML = null, decorated = false, cornerRadius = 0, reload = true,
               profile, parent = null, updateOwner = parent, cascade = parent ? false : 'single', cascadeGroup = id, chrome = null, recoverWebView = false, dockable = true}) {
    super({adapter, id, title, reload, cascade, cascadeGroup, updateOwner});
    this.dockingEnabled = dockable;
    this.browserProfile = profile === undefined && parent ? parent.browserProfile
      : new BrowserProfile(profile === undefined ? false : profile);
    this.identifier = identifier;
    this.recoverWebView = recoverWebView;
    if (chrome !== null && chrome !== 'custom') throw Error('Unknown window chrome');
    this.styledWindow = chrome === 'custom' ? new StyledWindow(this) : null;
    this.decorated = this.styledWindow ? false : decorated;
    this.documentHTML = documentHTML;
    this.cornerRadius = cornerRadius;
    this.origin = url.match(/^https?:\/\/[^/]+/)[0];
    this.focusLabel = focusLabel;
    this.chooseLabel = chooseLabel;
    this.aspectRatio = aspectRatio;
    this.menuTop = menuTop;
    this.controlsMargin = controlsMargin;
    this.homeURL = url;
    this.focusPage = page;
    this.state = {width: 960, height: 600, x: null, y: null, top: false, compact: true, fullscreen: false};
    this.engineTest = Boolean(this.options['engine-test']);
    this.uiTest = Boolean(this.options['ui-test']);
    this.fitVideoFrame = fitVideoFrame;
    this.engineHTML = engineHTML;
    this.uiTestHTML = uiTestHTML;
    this.engineProbe = engineProbe;
    this.wide = wide;
  }

  pageScript() { return '(' + this.focusPage.toString() + ')(' + this.state.compact + ',' + JSON.stringify(this.cameraInfo || null) + ');'; }


  run() {
    if (this.options['self-test']) {
      this.check(fitVideoFrame(1280, 540, 960, 540, 0, 0)[1] === 720, 'Horizontal aspect');
      this.check(fitVideoFrame(960, 720, 960, 540, 0, 0)[0] === 1280, 'Vertical aspect');
      this.check(fitVideoFrame(1296, 578, 976, 578, 16, 38)[1] === 758, 'Decorated aspect');
      console.log(this.id + ' model self-test passed');
      return;
    }
    this.prepare();
    this.adapter.runWebView(this);
  }

  prepare() {
    if (this.adapter.prepareApplication) return this.adapter.prepareApplication(this);
    const app = this;
    const storage = this.storage ??= new Storage();
    this.windows = storage.windows;
    this.libc = storage.libc;
    this.kernel = storage.kernel;
    if (this.windows) this.configRoot = app.environment('LOCALAPPDATA');
    else {
      const home = app.environment('HOME');
      this.configRoot = nicotine.platform === 'macos'
        ? home && home + '/Library/Application Support'
        : app.environment('XDG_CONFIG_HOME') || (home && home + '/.config');
    }
    app.check(app.configRoot, 'Cannot determine the user configuration directory');
    this.directory = `${app.configRoot}/nicotine/${app.id}`;
    app.mkdir(app.directory);
    this.browserProfile.prepare(this);
    try {
    const saved = JSON.parse(app.readText(`${app.directory}/window.json`) || '{}');
    for (const key of ['width', 'height']) if (Number.isInteger(saved[key]) && saved[key] >= 240 && saved[key] <= 8192) app.state[key] = saved[key];
    for (const key of ['x', 'y']) if (Number.isInteger(saved[key]) && Math.abs(saved[key]) < 100000) app.state[key] = saved[key];
    for (const key of ['top', 'fullscreen']) if (typeof saved[key] === 'boolean') app.state[key] = saved[key];
  } catch (_) { /* Missing or invalid preferences use documented defaults. */ }
    this.lastSaved = JSON.stringify(app.state);
    this.launchArguments = startupArguments();
    this.login = app.startup();
    if (!app.engineTest && !app.uiTest && !app.options.probe && app.login.enabled()) app.login.set(true);
  }

  environment(name) {
    return (this.storage ??= new Storage()).environment(name);
  }

  mkdir(path) {
    return (this.storage ??= new Storage()).mkdir(path);
  }

  open(path, mode) {
    const app = this;
    return app.windows ? app.libc.ptr._wfopen(app.wide(path), app.wide(mode)) : app.libc.ptr.fopen(path, mode);
  }

  readText(path) {
    const text = File.readText(path, 4 * 1024 * 1024);
    this.check(text.length < 1024 * 1024, 'Settings file is too large');
    return text;
  }

  writeBytes(path, bytes) {
    return (this.storage ??= new Storage()).write(path, bytes);
  }

  writeText(path, text) {
    return (this.storage ??= new Storage()).writeText(path, text);
  }

  save() {
    const app = this;
    if (app.engineTest) return;
    app.recordWindowGeometry([app.state.x, app.state.y, app.state.width, app.state.height]);
    const text = JSON.stringify(app.state);
    if (text === app.lastSaved) return;
    app.writeText(`${app.directory}/window.json`, text + '\n');
    app.lastSaved = text;
  }

  startup() {
    const app = this;
    const getArguments = () => app.launchArguments;
    if (app.windows) return windowsLoginStartup(app, getArguments);
    if (nicotine.platform === 'macos') return macLoginStartup(app, app.identifier, getArguments);
    return linuxLoginStartup(app, app.id, app.title, getArguments);
  }

}
