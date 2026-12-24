import {Java} from '../../../jni/java.js';

const type = name => Java.type(name);
const activity = type('android/app/Activity');
const object = type('java/lang/Object');
const requestCredential = 19021;

// Android owns the prompt and Keystore authentication state.
export class Authentication {
  constructor(host, title = 'Unlock', subtitle = 'Confirm your identity') {
    this.title = title;
    this.subtitle = subtitle;
    this.host = host;
    this.prompting = false;
    this.callbacks = [];
    this.unlocked = false;
    this.foreground = true;
    this.foregroundBeforeResume = true;
    this.error = '';
    const window = activity.method('getWindow', '()Landroid/view/Window;')(host);
    try { type('android/view/Window').method('addFlags', '(I)V')(window, 8192); }
    finally { Java.release(window); }
    this.application = activity.method('getApplication', '()Landroid/app/Application;')(host);
    this.lifecycle = Java.proxy(['android/app/Application$ActivityLifecycleCallbacks'], (method, current, bundle) => {
      try {
        if (!current || !object.method('equals', '(Ljava/lang/Object;)Z')(current, host)) return;
        if (method === 'onActivityResumed') { this.foregroundBeforeResume = this.foreground; this.foreground = true; }
        if (method === 'onActivityStopped') {
          this.foreground = false;
          if (!this.prompting) this.lock();
        }
        if (method === 'onActivityDestroyed') this.lock();
      } finally { if (current) Java.release(current); if (bundle) Java.release(bundle); }
    });
    type('android/app/Application').method('registerActivityLifecycleCallbacks',
      '(Landroid/app/Application$ActivityLifecycleCallbacks;)V')(this.application, this.lifecycle.object);
  }

  lock() { this.unlocked = false; }
  takeError() { const error = this.error; this.error = ''; return error; }
  finish(success, message = '') {
    this.prompting = false;
    this.unlocked = success;
    this.error = message;
  }

  request() {
    if (this.prompting || this.unlocked) return;
    // Terminal prompt callbacks are no longer in use by Android once the
    // callback has returned. Retire them before creating another prompt.
    this.callbacks = this.callbacks.filter(entry => {
      if (!entry.finished) return true;
      Java.release(entry.cancellation);
      Java.release(entry.callback);
      return false;
    });
    const sdk = type('android/os/Build$VERSION').staticField('SDK_INT', 'I')();
    if (sdk < 28) { this.finish(false, 'The authenticator requires Android 9 or later.'); return; }
    const keyguard = type('android/content/Context').method('getSystemService',
      '(Ljava/lang/String;)Ljava/lang/Object;')(this.host, 'keyguard');
    try {
      if (!keyguard || !type('android/app/KeyguardManager').method('isDeviceSecure', '()Z')(keyguard)) {
        this.finish(false, 'Set a screen lock on this device to use the authenticator.'); return;
      }
      this.prompting = true;
      if (sdk < 30) { this.screenLock(keyguard); return; }
      this.biometric();
    } catch (error) {
      this.finish(false, 'Could not open device authentication.');
      console.error(error.stack || error);
    } finally { if (keyguard) Java.release(keyguard); }
  }

  screenLock(keyguard) {
    const intent = type('android/app/KeyguardManager').method('createConfirmDeviceCredentialIntent',
      '(Ljava/lang/CharSequence;Ljava/lang/CharSequence;)Landroid/content/Intent;')(keyguard, this.title, this.subtitle);
    if (!intent) { this.finish(false, 'Set a screen lock on this device to use the authenticator.'); return; }
    try { activity.method('startActivityForResult', '(Landroid/content/Intent;I)V')(this.host, intent, requestCredential); }
    finally { Java.release(intent); }
  }

  activityResult(request, result) {
    if (request !== requestCredential || !this.prompting) return false;
    this.finish(result === -1, result === -1 ? '' : 'Authenticator locked.');
    return true;
  }

  biometric() {
    const builderType = type('android/hardware/biometrics/BiometricPrompt$Builder');
    const builder = builderType.constructor('(Landroid/content/Context;)V')(this.host);
    let returned, prompt, executor;
    try {
      returned = builderType.method('setTitle', '(Ljava/lang/CharSequence;)Landroid/hardware/biometrics/BiometricPrompt$Builder;')(builder, this.title);
      Java.release(returned);
      returned = builderType.method('setSubtitle', '(Ljava/lang/CharSequence;)Landroid/hardware/biometrics/BiometricPrompt$Builder;')(builder, this.subtitle);
      Java.release(returned);
      // BIOMETRIC_STRONG | DEVICE_CREDENTIAL, matching the Keystore policy.
      returned = builderType.method('setAllowedAuthenticators', '(I)Landroid/hardware/biometrics/BiometricPrompt$Builder;')(builder, 15 | 32768);
      Java.release(returned);
      prompt = builderType.method('build', '()Landroid/hardware/biometrics/BiometricPrompt;')(builder);
      executor = activity.method('getMainExecutor', '()Ljava/util/concurrent/Executor;')(this.host);
      const cancellation = type('android/os/CancellationSignal').constructor('()V')();
      const entry = {cancellation, callback:null, finished:false};
      const callback = Java.subclass('android/hardware/biometrics/BiometricPrompt$AuthenticationCallback', {
        onAuthenticationSucceeded: result => { if (result) Java.release(result); entry.finished = true; this.finish(true); },
        onAuthenticationError: (code, message) => {
          let detail = '';
          try { if (message) detail = typeof message === 'string' ? message : object.method('toString', '()Ljava/lang/String;')(message); }
          finally { if (message && typeof message !== 'string') Java.release(message); }
          entry.finished = true;
          this.finish(false, code === 5 || code === 10 ? 'Authenticator locked.' : detail);
        },
      });
      entry.callback = callback;
      this.callbacks.push(entry);
      type('android/hardware/biometrics/BiometricPrompt').method('authenticate',
        '(Landroid/os/CancellationSignal;Ljava/util/concurrent/Executor;Landroid/hardware/biometrics/BiometricPrompt$AuthenticationCallback;)V')
        (prompt, cancellation, executor, callback);
    } finally {
      if (executor) Java.release(executor);
      if (prompt) Java.release(prompt);
      Java.release(builder);
    }
  }

  close() {
    this.lock();
    type('android/app/Application').method('unregisterActivityLifecycleCallbacks',
      '(Landroid/app/Application$ActivityLifecycleCallbacks;)V')(this.application, this.lifecycle.object);
    this.lifecycle.close();
    Java.release(this.application);
    for (const {callback, cancellation} of this.callbacks) {
      type('android/os/CancellationSignal').method('cancel', '()V')(cancellation);
      Java.release(cancellation);
      Java.release(callback);
    }
    this.callbacks = [];
  }
}
