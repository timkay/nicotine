import { errorDescription } from '../error-description.js';
import { Java } from '../../jni/java.js';

const activityType = Java.type('android/app/Activity');
const hostType = Java.type('org/nicotine/android/HostActivity');
const handlerType = Java.type('android/os/Handler');

export class AndroidWindowAdapter {
  constructor() {
    this.activity = Java.host;
    // An ARM engine running under Android ABI translation has its own libc
    // environment. Use the Activity's private files directory in that libc too.
    const files = activityType.method('getFilesDir', '()Ljava/io/File;')(this.activity);
    try {
      const home = Java.type('java/io/File').method('getAbsolutePath', '()Ljava/lang/String;')(files);
      const libc = Native.library('libc.so');
      for (const name of ['HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME']) {
        if (libc.setenv(name, home, 1) !== 0) throw Error('Cannot initialize Android ' + name);
      }
    } finally { Java.release(files); }
    const looper = Java.type('android/os/Looper').staticMethod('getMainLooper', '()Landroid/os/Looper;')();
    this.handler = handlerType.constructor('(Landroid/os/Looper;)V')(looper);
    Java.release(looper);
    this.active = true;
    this.timers = new Set();
  }

  startWindow(app) {
    if (!app.prepareArguments()) { app.cancelLaunch?.(); return; }
    this.app = app;
    app.beginLaunch();
    app.reloadEnabled = false;
    app.windowCapabilities = {alwaysOnTop: false, restorePosition: false,
      limitation: 'Android manages app windows.'};
    app.quit = () => {
      app.finishLaunch(app.callbackFailure ? 1 : 0);
      activityType.method('finish', '()V')(this.activity);
    };
    app.save = () => {}; // Android owns placement; app data persists independently.
    app.beginDrag = () => {};
    app.beginResize = () => {};
    app.resizeWindow = () => {};
    const lifecycle = Java.callback((event, ...args) => {
      if (event === 'back') return this.back?.() === true;
      if (event === 'activityResult') {
        const [request, result, data] = args;
        try { this.activityResult?.(request, result, data); }
        finally { if (data) Java.release(data); }
        return;
      }
      if (event === 'destroy') this.close();
      else {
        this.active = event === 'resume';
        if (!this.active) this.pause?.();
        for (const timer of this.timers) this.schedule(timer);
        if (this.active) app.tick?.();
      }
    });
    this.lifecycle = lifecycle;
    hostType.method('setLifecycle', '(J)V')(this.activity, lifecycle);
    // The shared poll also drains pending JavaScript jobs, including the lazy
    // update-check import. WebView apps do not otherwise have a drawing tick.
    this.watch(() => app.pollReload(), 1000);
    try {
      const pending = app.run();
      pending?.catch?.(error => { app.failLaunch(); console.error(errorDescription(error)); app.quit(); });
      return pending;
    } catch (error) { app.failLaunch(); throw error; }
  }

  prepareApplication(app) {
    app.windows = false;
    app.libc = Native.library('libc.so');
    app.kernel = null;
    app.configRoot = app.environment('XDG_CONFIG_HOME');
    app.directory = `${app.configRoot}/nicotine/${app.id}`;
    app.mkdir(app.directory);
    app.state.top = false;
    app.login = {enabled: () => false, set: () => { throw Error('Start at login is unavailable on Android.'); }};
  }

  schedule(timer) {
    handlerType.method('removeCallbacks', '(Ljava/lang/Runnable;)V')(this.handler, timer.proxy.object);
    if (!this.active || timer.closed) return;
    const delay = typeof timer.delay === 'function' ? timer.delay() : timer.delay;
    if (!timer.closed && Number.isFinite(delay)) {
      const milliseconds = BigInt(Math.max(1, Math.ceil(delay)));
      handlerType.method('postDelayed', '(Ljava/lang/Runnable;J)Z')(this.handler, timer.proxy.object, milliseconds);
    }
  }

  watch(callback, delay = 1000) {
    const timer = {closed: false, delay};
    timer.proxy = Java.proxy(['java/lang/Runnable'], () => {
      if (timer.closed || !this.active) return;
      try { callback(); } catch (error) { console.error(errorDescription(error)); }
      finally { if (!timer.closed) this.schedule(timer); }
    });
    this.timers.add(timer);
    this.schedule(timer);
    return () => {
      if (timer.closed) return;
      timer.closed = true;
      this.schedule(timer);
      timer.proxy.close();
      this.timers.delete(timer);
    };
  }

  mount(content) {
    const viewType = Java.type('android/view/View');
    const insetsType = Java.type('android/view/WindowInsets');
    const sdk = Java.type('android/os/Build$VERSION').staticField('SDK_INT', 'I')();
    this.root = Java.type('android/widget/FrameLayout').constructor('(Landroid/content/Context;)V')(this.activity);
    this.insets = Java.proxy(['android/view/View$OnApplyWindowInsetsListener'], (method, view, insets) => {
      let edges;
      if (sdk >= 30) {
        const types = Java.type('android/view/WindowInsets$Type');
        const mask = types.staticMethod('systemBars', '()I')() | types.staticMethod('ime', '()I')();
        const dimensions = insetsType.method('getInsets', '(I)Landroid/graphics/Insets;')(insets, mask);
        const dimensionsType = Java.type('android/graphics/Insets');
        edges = ['left', 'top', 'right', 'bottom'].map(edge => dimensionsType.field(edge, 'I')(dimensions));
        Java.release(dimensions);
      } else edges = ['Left', 'Top', 'Right', 'Bottom'].map(edge =>
        insetsType.method('getSystemWindowInset' + edge, '()I')(insets));
      viewType.method('setPadding', '(IIII)V')(view, ...edges);
      Java.release(view);
      return insets;
    });
    viewType.method('setOnApplyWindowInsetsListener', '(Landroid/view/View$OnApplyWindowInsetsListener;)V')(this.root, this.insets.object);
    viewType.method('setSystemUiVisibility', '(I)V')(this.root, 8192 | 16);
    const layout = Java.type('android/widget/FrameLayout$LayoutParams').constructor('(II)V')(-1, -1);
    Java.type('android/view/ViewGroup').method('addView', '(Landroid/view/View;Landroid/view/ViewGroup$LayoutParams;)V')(this.root, content, layout);
    Java.release(layout);
    activityType.method('setContentView', '(Landroid/view/View;)V')(this.activity, this.root);
  }
  unmount() {
    if (!this.root) return;
    Java.type('android/view/View').method('setOnApplyWindowInsetsListener', '(Landroid/view/View$OnApplyWindowInsetsListener;)V')(this.root, null);
    this.insets?.close();
    Java.release(this.root);
    this.root = null;
  }
  close() {
    if (this.disposed) return;
    if (this.aboutDialog) {
      Java.type('android/app/Dialog').method('dismiss', '()V')(this.aboutDialog);
      Java.release(this.aboutDialog);
      this.aboutDialog = null;
    }
    this.aboutPrivacyListener?.close();
    this.aboutPrivacyListener = null;
    this.app?.updates?.close();
    this.app?.settingsWindow?.quit();
    this.disposed = true;
    this.active = false;
    for (const timer of this.timers) {
      timer.closed = true;
      this.schedule(timer);
      timer.proxy.close();
    }
    this.timers.clear();
    if (this.lifecycle) Java.releaseCallback(this.lifecycle);
    Java.release(this.handler);
    this.closed?.();
  }
  openURL(url) {
    const uri = Java.type('android/net/Uri').staticMethod('parse', '(Ljava/lang/String;)Landroid/net/Uri;')(url);
    const intent = Java.type('android/content/Intent').constructor('(Ljava/lang/String;Landroid/net/Uri;)V')('android.intent.action.VIEW', uri);
    try {
      const start = activityType.method('startActivity', '(Landroid/content/Intent;)V');
      if (url.startsWith('https://play.google.com/store/apps/details?id=')) {
        const target = Java.type('android/content/Intent').method('setPackage', '(Ljava/lang/String;)Landroid/content/Intent;');
        Java.release(target(intent, 'com.android.vending'));
        try { start(this.activity, intent); return; }
        catch {
          // Play may be disabled or only provide licensing. Keep the HTTPS listing.
          Java.release(target(intent, null));
        }
      }
      start(this.activity, intent);
    } finally { Java.release(intent); Java.release(uri); }
  }
  showAbout(app = this.app) {
    if (this.aboutDialog) {
      Java.type('android/app/Dialog').method('dismiss', '()V')(this.aboutDialog);
      Java.release(this.aboutDialog);
    }
    const Builder = Java.type('android/app/AlertDialog$Builder');
    const builder = Builder.constructor('(Landroid/content/Context;)V')(this.activity);
    for (const [method, value] of [['setTitle', 'About ' + app.title], ['setMessage', app.aboutText]])
      Java.release(Builder.method(method, '(Ljava/lang/CharSequence;)Landroid/app/AlertDialog$Builder;')(builder, value));
    const signature = '(Ljava/lang/CharSequence;Landroid/content/DialogInterface$OnClickListener;)Landroid/app/AlertDialog$Builder;';
    Java.release(Builder.method('setPositiveButton', signature)(builder, 'Close', null));
    if (app.privacyPolicyURL) {
      this.aboutPrivacyListener ??= Java.proxy(['android/content/DialogInterface$OnClickListener'], (method, dialog) => {
        Java.release(dialog);
        app.openPrivacyPolicy();
      });
      Java.release(Builder.method('setNeutralButton', signature)(builder, 'Privacy Policy', this.aboutPrivacyListener.object));
    }
    this.aboutDialog = Builder.method('show', '()Landroid/app/AlertDialog;')(builder);
    Java.release(builder);
  }
  openFolder() { throw Error('This checklist is stored in private Android app storage.'); }
  showError(error) { console.error(error.message); }
}
