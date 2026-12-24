import {computerName} from './computer-name.js';
import {AndroidWebViewAdapter} from '../../android/webview.js';
import {Java} from '../../../jni/java.js';
import {Worker} from '../../android/worker.js';
import {hmac} from './hmac.js';
import {Vault, encodeText, hasAccounts, readRecords} from './vault.js';
import {Authentication} from './authentication.js';
import {Backup} from './backup.js';
import {receiveShare} from './share.js';
import {HidRegistration} from './hid.js';
import {ComputerDiscovery} from './discovery.js';
import {Keyboard, KeyboardState} from './keyboard-state.js';
import {CameraScanner} from './camera.js';

export class MobileInput extends AndroidWebViewAdapter {
  get supportsKeyboard() { return true; }
  get hasAccounts() { return hasAccounts(Java.host); }
  get unlocked() { return this.authentication.unlocked; }
  get foreground() { return this.authentication.foreground; }
  hmac(name, secret, counter) { return hmac(name, secret, counter); }
  readRecords(text, list, field) { return readRecords(text, list, field); }
  backupWorker(input) {
    return new Worker('js/nicotine/secure-input/android/password-cipher.js', input);
  }
  encodeText(text) { return encodeText(text); }
  back() { return this.events.back(); }
  runWebView(app) {
    this.app = app;
    this.keyboard = new KeyboardState();
    this.hidRegistration = new HidRegistration(this.keyboard, Java.host, app.title);
    this.discovery = new ComputerDiscovery(Java.host, this.options.filterDevices);
    this.authentication = new Authentication(Java.host, 'Unlock ' + app.title, this.options.reason);
    this.backupJob = new Backup(Java.host, this.options.backupName);
    this.retiredScannerWorkers = [];
    this.receiveShare(true);
    this.installVaultLifecycle();
    this.watch(() => this.events.refresh(), 200);
    const pending = super.runWebView(app);
    this.events.started();
    return pending;
  }
  applyWindowMode(mode) {
    if (this.windowMode === mode) return;
    const activity = Java.type('android/app/Activity');
    const windowType = Java.type('android/view/Window');
    const window = activity.method('getWindow','()Landroid/view/Window;')(Java.host);
    let resources, metrics;
    try {
      let width = -1, height = -1, dim = 0;
      if (mode === 1) { width = 1; height = 1; }
      else if (mode === 0 || mode === 3) {
        resources = activity.method('getResources','()Landroid/content/res/Resources;')(Java.host);
        metrics = Java.type('android/content/res/Resources').method('getDisplayMetrics','()Landroid/util/DisplayMetrics;')(resources);
        const display = Java.type('android/util/DisplayMetrics');
        const density = display.field('density','F')(metrics);
        const screenWidth = display.field('widthPixels','I')(metrics);
        const screenHeight = display.field('heightPixels','I')(metrics);
        const margin = Math.trunc(32 * density);
        width = Math.min(Math.trunc((mode === 0 ? 440 : 360) * density), screenWidth - margin);
        height = mode === 0 ? Math.min(Math.trunc(590 * density), screenHeight - margin) : Math.trunc(180 * density);
        dim = mode === 0 ? 0.32 : 0.15;
      }
      windowType.method('setDimAmount','(F)V')(window, dim);
      if (mode === 1 || mode === 2) {
        const transparent = Java.type('android/R$color').staticField('transparent','I')();
        windowType.method('setBackgroundDrawableResource','(I)V')(window, transparent);
      }
      windowType.method('setLayout','(II)V')(window, width, height);
      this.windowMode = mode;
    } finally {
      if (metrics) Java.release(metrics);
      if (resources) Java.release(resources);
      Java.release(window);
    }
  }
  connect(address) { this.hidRegistration.connect(address); }
  keyboardState() {
    const get = (name, signature) => Keyboard.field(name, signature)(this.keyboard);
    const devices = [];
    const adapter = get('adapter', 'Landroid/bluetooth/BluetoothAdapter;');
    let bonded, iterator, preferences, host;
    try {
      if (adapter && this.hidRegistration.permitted() &&
          Java.type('android/bluetooth/BluetoothAdapter').method('isEnabled', '()Z')(adapter)) {
        bonded = Java.type('android/bluetooth/BluetoothAdapter').method('getBondedDevices', '()Ljava/util/Set;')(adapter);
        iterator = Java.type('java/util/Set').method('iterator', '()Ljava/util/Iterator;')(bonded);
        const it = Java.type('java/util/Iterator'), deviceType = Java.type('android/bluetooth/BluetoothDevice');
        while (it.method('hasNext', '()Z')(iterator)) {
          const device = it.method('next', '()Ljava/lang/Object;')(iterator);
          let classification;
          try {
            classification = deviceType.method('getBluetoothClass', '()Landroid/bluetooth/BluetoothClass;')(device);
            devices.push({name:computerName(device) || 'Unnamed computer',
              address:deviceType.method('getAddress', '()Ljava/lang/String;')(device),
              majorClass:classification ? Java.type('android/bluetooth/BluetoothClass').method('getMajorDeviceClass', '()I')(classification) : null});
          } finally { if (classification) Java.release(classification); Java.release(device); }
        }
      }
      this.discovery.poll(adapter, devices);
      preferences = this.preferences();
      host = get('host', 'Landroid/bluetooth/BluetoothDevice;');
      return {status:get('status', 'Ljava/lang/String;'), devices,
        preferredAddress:Java.type('android/content/SharedPreferences').method('getString', '(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;')(preferences, 'host', ''),
        connected:!!host, selected:host ? Java.type('android/bluetooth/BluetoothDevice').method('getAddress', '()Ljava/lang/String;')(host) : '',
        connectedName:host ? computerName(host) || 'Unnamed computer' : '',
        busy:get('busy', 'Z'), candidatesNeeded:get('candidatesNeeded', 'Z')};
    } finally {
      if (host) Java.release(host);
      if (preferences) Java.release(preferences);
      if (iterator) Java.release(iterator);
      if (bonded) Java.release(bonded);
      if (adapter) Java.release(adapter);
    }
  }
  supplyCandidates(addresses) {
    const field = (name, signature) => Keyboard.field(name, signature);
    const host = field('host', 'Landroid/bluetooth/BluetoothDevice;')(this.keyboard);
    const trying = field('trying', 'Landroid/bluetooth/BluetoothDevice;')(this.keyboard);
    let adapter, list;
    try {
      if (!field('candidatesNeeded','Z')(this.keyboard) || host || trying ||
          !field('registered','Z')(this.keyboard) || field('closed','Z')(this.keyboard)) return;
      field('candidatesNeeded','Z')(this.keyboard, false);
      adapter = field('adapter','Landroid/bluetooth/BluetoothAdapter;')(this.keyboard);
      list = field('candidates','Ljava/util/ArrayList;')(this.keyboard);
      const adapterType = Java.type('android/bluetooth/BluetoothAdapter');
      const deviceType = Java.type('android/bluetooth/BluetoothDevice');
      const listType = Java.type('java/util/ArrayList');
      for (const address of addresses) {
        const device = adapterType.method('getRemoteDevice','(Ljava/lang/String;)Landroid/bluetooth/BluetoothDevice;')(adapter, address);
        try {
          if (deviceType.method('getBondState','()I')(device) === 12 &&
              !listType.method('contains','(Ljava/lang/Object;)Z')(list, device))
            listType.method('add','(Ljava/lang/Object;)Z')(list, device);
        } finally { Java.release(device); }
      }
      this.hidRegistration.nextComputer();
    } finally {
      if (host) Java.release(host); if (trying) Java.release(trying);
      if (adapter) Java.release(adapter); if (list) Java.release(list);
    }
  }
  presentationState() {
    return {
      pending:!!this.keyboard.get('pending'),
      returnAfterSend:this.keyboard.get('pendingReturn'),
      received:this.keyboard.get('received'),
      now:Java.type('android/os/SystemClock').staticMethod('elapsedRealtime','()J')(),
      focused:Java.type('android/app/Activity').method('hasWindowFocus','()Z')(Java.host),
      permitted:this.hidRegistration.permitted(),
      busy:Keyboard.field('busy','Z')(this.keyboard),
    };
  }
  receiveShare(initial) {
    receiveShare(Java.host, initial, this.authentication.foregroundBeforeResume,
      (text, returnAfterSend) => this.queueText(text, returnAfterSend));
  }
  updateFocus(focused) {
    this.hidRegistration.pollFocus(focused);
    if (focused) this.hidRegistration.register();
    else this.hidRegistration.rejected = false;
  }
  pollKeyboardSender() {
    const field = (name, descriptor) => Keyboard.field(name, descriptor);
    const generation = field('typingGeneration', 'I');
    const busy = field('busy', 'Z');
    const sending = field('sending', '[B');
    const status = field('status', 'Ljava/lang/String;');
    if (this.typingWorker) {
      let result;
      try { result = this.typingWorker.poll(); }
      catch (error) { result = 'press-failed'; console.error(error.stack || error); }
      if (result === undefined) return;
      this.typingWorker = null;
      if (generation(this.keyboard) !== this.typingGeneration) return;
      sending(this.keyboard, null);
      busy(this.keyboard, false);
      if (result === 'sent') {
        status(this.keyboard, 'Text sent.');
        const returnAfterSend = field('returnAfterSend', 'Z');
        if (returnAfterSend(this.keyboard)) {
          returnAfterSend(this.keyboard, false);
          Java.type('android/app/Activity').method('moveTaskToBack', '(Z)Z')(Java.host, true);
        }
      } else if (result === 'release-failed') {
        this.hidRegistration.disconnect();
        status(this.keyboard, 'Key release failed. Disconnect and check the computer.');
      } else if (result !== 'cancelled') status(this.keyboard, 'Typing failed. Share again; some keys may have been sent.');
      return;
    }
    if (!busy(this.keyboard)) return;
    const data = sending(this.keyboard);
    const hid = field('hid', 'Landroid/bluetooth/BluetoothHidDevice;')(this.keyboard);
    const computer = field('host', 'Landroid/bluetooth/BluetoothDevice;')(this.keyboard);
    let reports;
    try {
      if (!data || !hid || !computer) throw Error('Bluetooth keyboard connection was lost');
      reports = Java.elements('[B', data);
      this.typingGeneration = generation(this.keyboard);
      this.typingWorker = new Worker('js/nicotine/secure-input/android/keyboard-sender.js', {
        reports, generation:this.typingGeneration, enter:field('sendEnter', 'Z')(this.keyboard),
      }, [this.keyboard.generation, this.keyboard.busy, this.keyboard.closed, hid, computer]);
    } catch (error) {
      sending(this.keyboard, null);
      busy(this.keyboard, false);
      status(this.keyboard, 'Typing failed. Share again; some keys may have been sent.');
      throw error;
    } finally {
      if (reports) reports.fill(0);
      if (data) Java.release(data);
      if (hid) Java.release(hid);
      if (computer) Java.release(computer);
    }
  }
  queueText(text, returnAfterSend = false) {
    const field = name => (...values) => values.length ? this.keyboard.set(name, values[0]) : this.keyboard.get(name);
    field('pending')(null);
    field('pendingReports')(null);
    field('shareError')(null);
    let reports, values;
    try {
      values = this.options.keyboardReports(text);
      reports = Java.array('[B', values);
      field('pendingReturn')(returnAfterSend);
      field('received')(Java.type('android/os/SystemClock').staticMethod('elapsedRealtime', '()J')());
      field('pendingReports')(reports);
      field('pending')(text);
    } catch (error) {
      field('shareError')(String(error.message || error));
    } finally { if (values) values.fill(0); if (reports) Java.release(reports); }
  }
  pairing() { this.discovery.open(address => this.connect(address)); }
  disconnect() { this.hidRegistration.disconnect(); }
  pollPending() {
    const shared = name => (...values) => values.length ? this.keyboard.set(name, values[0]) : this.keyboard.get(name);
    const member = (name, signature) => Keyboard.field(name, signature);
    const error = shared('shareError', 'Ljava/lang/String;')();
    if (error) { member('status', 'Ljava/lang/String;')(this.keyboard, error); shared('shareError', 'Ljava/lang/String;')(null); }
    const pending = shared('pending', 'Ljava/lang/String;')();
    const now = Java.type('android/os/SystemClock').staticMethod('elapsedRealtime', '()J')();
    if (pending && now - shared('received', 'J')() > 30000n) {
      shared('pending', 'Ljava/lang/String;')(null); shared('pendingReports', '[B')(null);
      member('status', 'Ljava/lang/String;')(this.keyboard, 'Shared text expired. Share it again when connected.');
      return;
    }
    const reports = shared('pendingReports', '[B')();
    const host = member('host', 'Landroid/bluetooth/BluetoothDevice;')(this.keyboard);
    try {
      if (!pending || !reports || !host || member('busy', 'Z')(this.keyboard) ||
          !Java.type('android/app/Activity').method('hasWindowFocus', '()Z')(Java.host)) return;
      member('sending', '[B')(this.keyboard, reports);
      shared('pendingReports', '[B')(null); shared('pending', 'Ljava/lang/String;')(null);
      member('busy', 'Z')(this.keyboard, true);
      member('returnAfterSend', 'Z')(this.keyboard, shared('pendingReturn', 'Z')());
      member('sendEnter', 'Z')(this.keyboard, this.appendEnter());
      member('status', 'Ljava/lang/String;')(this.keyboard, 'Typing…');
      const generation = member('typingGeneration', 'I');
      generation(this.keyboard, generation(this.keyboard) + 1);
    } finally { if (reports) Java.release(reports); if (host) Java.release(host); }
  }
  preferences() {
    return Java.type('android/app/Activity').method('getPreferences','(I)Landroid/content/SharedPreferences;')(Java.host, 0);
  }
  appendEnter() {
    const preferences = this.preferences();
    try {
      return Boolean(Java.type('android/content/SharedPreferences').method('getBoolean','(Ljava/lang/String;Z)Z')
        (preferences, 'appendEnter', false));
    } finally { Java.release(preferences); }
  }
  enter(value) {
    const preferences = this.preferences();
    const editor = Java.type('android/content/SharedPreferences').method('edit','()Landroid/content/SharedPreferences$Editor;')(preferences);
    try {
      const type = Java.type('android/content/SharedPreferences$Editor');
      const result = type.method('putBoolean','(Ljava/lang/String;Z)Landroid/content/SharedPreferences$Editor;')(editor, 'appendEnter', value);
      Java.release(result);
      type.method('apply','()V')(editor);
    } finally { Java.release(editor); Java.release(preferences); }
  }
  unlock() { this.authentication.request(); }
  activityResult(request, result, intent) {
    if (this.authentication.activityResult(request, result) || this.backupJob.activityResult(request, result, intent)) return;
    if (request !== 19022 || !this.imagePickerPending) return;
    this.imagePickerPending = false;
    if (result !== -1 || !intent) return;
    const uri = Java.type('android/content/Intent').method('getData', '()Landroid/net/Uri;')(intent);
    if (!uri) return;
    try { this.imageWorker = new Worker('js/nicotine/secure-input/android/qr-image.js', null, [Java.host, uri]); }
    catch (error) { this.imageResult = 'error:Could not read a QR code from that image.'; }
    finally { Java.release(uri); }
  }
  installVaultLifecycle() {
    const activity = Java.type('android/app/Activity');
    const application = activity.method('getApplication','()Landroid/app/Application;')(Java.host);
    this.vaultApplication = application;
    this.vaultLifecycle = Java.proxy(['android/app/Application$ActivityLifecycleCallbacks'], (method, current, state) => {
      try {
        if (method === 'onActivityStopped' && current &&
            Java.type('java/lang/Object').method('equals','(Ljava/lang/Object;)Z')(current, Java.host)) this.events.lock();
      } finally { if (current) Java.release(current); if (state) Java.release(state); }
    });
    Java.type('android/app/Application').method('registerActivityLifecycleCallbacks','(Landroid/app/Application$ActivityLifecycleCallbacks;)V')
      (application, this.vaultLifecycle.object);
  }
  canRecover(error) {
    return /^(?:InternalError: (?:android\.security\.keystore\.KeyPermanentlyInvalidatedException|java\.security\.UnrecoverableKeyException)(?::|$)|Error: Authenticator key unavailable\.)/.test(String(error));
  }
  openVault(recovering = false) {
    try {
      return new Vault(Java.host, () => this.events.ensureUnlocked(), {recovering,
        warning:message => { this.authentication.error = message; }});
    } catch (error) {
      if (String(error).includes('UserNotAuthenticatedException')) this.authentication.lock();
      throw error;
    }
  }
  newAccountId() {
    const uuid = Java.type('java/util/UUID');
    const value = uuid.staticMethod('randomUUID','()Ljava/util/UUID;')();
    try { return uuid.method('toString','()Ljava/lang/String;')(value); }
    finally { Java.release(value); }
  }
  scan() {
    if (this.scanner) return;
    this.previousMode = this.windowMode;
    this.scanner = new CameraScanner(this, value => { this.imageResult = value; this.scanner = null; });
    this.applyWindowMode(2);
  }
  cancelScan() { if (this.scanner) { this.scanner.close(); this.scanner = null; this.applyWindowMode(this.previousMode); } }
  torch() { this.scanner?.torch(); }
  pause() { this.scanner?.stopCamera(); }
  pollScanner() {
    this.retiredScannerWorkers = this.retiredScannerWorkers.filter(worker => {
      try { return worker.poll() === undefined; } catch (_) { return false; }
    });
    this.scanner?.poll();
  }
  importImage() {
    if (this.imagePickerPending || this.imageWorker) throw Error('An image import is already in progress.');
    const intentType = Java.type('android/content/Intent');
    const intent = intentType.constructor('(Ljava/lang/String;)V')('android.intent.action.OPEN_DOCUMENT');
    try {
      let returned = intentType.method('setType', '(Ljava/lang/String;)Landroid/content/Intent;')(intent, 'image/*'); Java.release(returned);
      returned = intentType.method('addCategory', '(Ljava/lang/String;)Landroid/content/Intent;')(intent, 'android.intent.category.OPENABLE'); Java.release(returned);
      this.imagePickerPending = true;
      Java.type('android/app/Activity').method('startActivityForResult', '(Landroid/content/Intent;I)V')(Java.host, intent, 19022);
    } catch (error) { this.imagePickerPending = false; throw error; }
    finally { Java.release(intent); }
  }
  pollImage() {
    if (!this.imageWorker) return;
    try {
      const result = this.imageWorker.poll();
      if (result === undefined) return;
      this.imageWorker = null;
      this.imageResult = result;
    } catch (error) {
      this.imageWorker = null;
      this.imageResult = 'error:Could not read a QR code from that image.';
    }
  }
  copySensitive(code, label) {
    const clip = Java.type('android/content/ClipData').staticMethod('newPlainText',
      '(Ljava/lang/CharSequence;Ljava/lang/CharSequence;)Landroid/content/ClipData;')(label, code);
    const extras = Java.type('android/os/PersistableBundle').constructor('()V')();
    Java.type('android/os/PersistableBundle').method('putBoolean','(Ljava/lang/String;Z)V')
      (extras, 'android.content.extra.IS_SENSITIVE', true);
    const description = Java.type('android/content/ClipData').method('getDescription','()Landroid/content/ClipDescription;')(clip);
    Java.type('android/content/ClipDescription').method('setExtras','(Landroid/os/PersistableBundle;)V')(description, extras);
    const clipboard = Java.type('android/content/Context').method('getSystemService','(Ljava/lang/String;)Ljava/lang/Object;')(Java.host, 'clipboard');
    Java.type('android/content/ClipboardManager').method('setPrimaryClip','(Landroid/content/ClipData;)V')(clipboard, clip);
    Java.release(clipboard); Java.release(description); Java.release(extras); Java.release(clip);
  }
  close() {
    this.cancelScan();
    if (this.imageWorker) this.imageWorker.cancel();
    if (this.vaultLifecycle) {
      Java.type('android/app/Application').method('unregisterActivityLifecycleCallbacks','(Landroid/app/Application$ActivityLifecycleCallbacks;)V')
        (this.vaultApplication, this.vaultLifecycle.object);
      this.vaultLifecycle.close(); this.vaultLifecycle = null;
      Java.release(this.vaultApplication); this.vaultApplication = null;
    }
    this.discovery?.close();
    this.hidRegistration?.close();
    if (this.keyboard) { this.keyboard.close(); this.keyboard=null; }
    this.events.lock();
    this.events.cancelBackup();
    this.authentication?.close();
    super.close();
  }
}
