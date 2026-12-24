import {computerName} from './computer-name.js';
import {Java} from '../../../jni/java.js';
import {Keyboard} from './keyboard-state.js';

const Device = Java.type('android/bluetooth/BluetoothDevice');
const HID = Java.type('android/bluetooth/BluetoothHidDevice');
const field = (name, signature) => Keyboard.field(name, signature);
const equal = (left, right) => left && right && Java.type('java/lang/Object').method('equals', '(Ljava/lang/Object;)Z')(left, right);

// The descriptor is the standard eight-byte USB keyboard input report.
const descriptor = [5,1,9,6,0xa1,1,5,7,0x19,0xe0,0x29,0xe7,
  0x15,0,0x25,1,0x75,1,0x95,8,0x81,2,0x95,1,0x75,8,0x81,1,
  0x95,6,0x75,8,0x15,0,0x25,0x65,5,7,0x19,0,0x29,0x65,0x81,0,0xc0];

export class HidRegistration {
  constructor(keyboard, host, name = "Bluetooth keyboard") {
    this.name = name;
    this.keyboard = keyboard; this.host = host; this.callbacks = []; this.rejected = false; this.pendingBond = null;
    this.service = Java.proxy(['android/bluetooth/BluetoothProfile$ServiceListener'], (method, profile, proxy) => {
      try {
        if (method === 'onServiceConnected') {
          if (this.get('closed', 'Z')) {
            const adapter = this.get('adapter', 'Landroid/bluetooth/BluetoothAdapter;');
            try { if (adapter) Java.type('android/bluetooth/BluetoothAdapter').method('closeProfileProxy', '(ILandroid/bluetooth/BluetoothProfile;)V')(adapter, profile, proxy); }
            finally { if (adapter) Java.release(adapter); }
          } else this.set('hid', 'Landroid/bluetooth/BluetoothHidDevice;', proxy);
        } else if (method === 'onServiceDisconnected') {
          this.set('hid', 'Landroid/bluetooth/BluetoothHidDevice;', null);
          for (const name of ['registered', 'registering', 'requested', 'focused']) this.set(name, 'Z', false);
          this.set('host', 'Landroid/bluetooth/BluetoothDevice;', null);
        }
      } finally { if (proxy) Java.release(proxy); }
    });
  }
  get(name, signature) { return field(name, signature)(this.keyboard); }
  set(name, signature, value) { field(name, signature)(this.keyboard, value); }
  permitted() {
    const sdk = Java.type('android/os/Build$VERSION').staticField('SDK_INT', 'I')();
    return sdk < 31 || Java.type('android/app/Activity').method('checkSelfPermission', '(Ljava/lang/String;)I')
      (this.host, 'android.permission.BLUETOOTH_CONNECT') === 0;
  }
  start() {
    const activity = Java.type('android/app/Activity');
    const sdk = Java.type('android/os/Build$VERSION').staticField('SDK_INT', 'I')();
    if (sdk < 28) { this.set('status', 'Ljava/lang/String;', 'Bluetooth keyboard mode requires Android 9 or later.'); return; }
    if (!this.permitted()) {
      const permissions = Java.array('[Ljava/lang/String;', ['android.permission.BLUETOOTH_CONNECT']);
      try { activity.method('requestPermissions', '([Ljava/lang/String;I)V')(this.host, permissions, 801); }
      finally { Java.release(permissions); }
      return;
    }
    if (this.get('requested', 'Z')) return;
    const manager = Java.type('android/content/Context').method('getSystemService', '(Ljava/lang/String;)Ljava/lang/Object;')(this.host, 'bluetooth');
    let adapter;
    try {
      adapter = manager && Java.type('android/bluetooth/BluetoothManager').method('getAdapter', '()Landroid/bluetooth/BluetoothAdapter;')(manager);
      this.set('adapter', 'Landroid/bluetooth/BluetoothAdapter;', adapter || null);
      if (!adapter) { this.set('status', 'Ljava/lang/String;', 'Bluetooth is unavailable.'); return; }
      const type = Java.type('android/bluetooth/BluetoothAdapter');
      if (!type.method('isEnabled', '()Z')(adapter)) { this.set('status', 'Ljava/lang/String;', 'Turn on Bluetooth, then tap Connect.'); return; }
      const requested = type.method('getProfileProxy', '(Landroid/content/Context;Landroid/bluetooth/BluetoothProfile$ServiceListener;I)Z')
        (adapter, this.host, this.service.object, 19);
      this.set('requested', 'Z', requested);
      if (!requested) this.set('status', 'Ljava/lang/String;', 'This device does not support Bluetooth keyboard mode.');
    } finally { if (adapter) Java.release(adapter); if (manager) Java.release(manager); }
  }
  pollFocus(focused) {
    if (focused && !this.get('focused', 'Z')) this.start();
    this.set('focused', 'Z', focused);
  }
  connect(address) {
    this.postPair = null;
    this.pendingBond = null;
    this.rejected = false;
    if (!this.permitted()) { this.start(); return; }
    const host = this.get('host', 'Landroid/bluetooth/BluetoothDevice;');
    try {
      if (address && host && Device.method('getAddress', '()Ljava/lang/String;')(host) !== address) {
        this.disconnect();
        this.set('host', 'Landroid/bluetooth/BluetoothDevice;', null);
      }
    } finally { if (host) Java.release(host); }
    if (address) {
      const preferences = Java.type('android/app/Activity').method('getPreferences', '(I)Landroid/content/SharedPreferences;')(this.host, 0);
      const editor = Java.type('android/content/SharedPreferences').method('edit', '()Landroid/content/SharedPreferences$Editor;')(preferences);
      try {
        const returned = Java.type('android/content/SharedPreferences$Editor').method('putString', '(Ljava/lang/String;Ljava/lang/String;)Landroid/content/SharedPreferences$Editor;')(editor, 'host', address);
        Java.release(returned);
        Java.type('android/content/SharedPreferences$Editor').method('apply', '()V')(editor);
      } finally { Java.release(editor); Java.release(preferences); }
    }
    this.start();
    if (address) {
      const adapter=this.get('adapter','Landroid/bluetooth/BluetoothAdapter;');
      let device;
      try {
        if (adapter) {
          device=Java.type('android/bluetooth/BluetoothAdapter').method('getRemoteDevice','(Ljava/lang/String;)Landroid/bluetooth/BluetoothDevice;')(adapter,address);
          const bond = Device.method('getBondState','()I')(device);
          if (bond !== 12) {
            if (bond !== 11 && !Device.method('createBond','()Z')(device)) { this.set('status','Ljava/lang/String;','Could not start pairing.'); return; }
            this.pendingBond={address, deadline:Date.now()+60000, observed:bond === 11};
            this.set('status','Ljava/lang/String;','Pairing in progress…');
            return;
          }
        }
      } finally { if(device) Java.release(device); if(adapter) Java.release(adapter); }
    }
    if (this.get('registered', 'Z')) this.reconnect();
  }
  disconnect() {
    this.postPair = null;
    this.pendingBond=null;
    const hid = this.get('hid', 'Landroid/bluetooth/BluetoothHidDevice;');
    const trying = this.get('trying', 'Landroid/bluetooth/BluetoothDevice;');
    const host = this.get('host', 'Landroid/bluetooth/BluetoothDevice;');
    try {
      this.clearCandidates();
      if (hid && trying) HID.method('disconnect', '(Landroid/bluetooth/BluetoothDevice;)Z')(hid, trying);
      this.set('trying', 'Landroid/bluetooth/BluetoothDevice;', null);
      this.set('typingGeneration', 'I', this.get('typingGeneration', 'I') + 1);
      this.set('sending', '[B', null);
      this.set('busy', 'Z', false);
      if (hid && host) {
        const empty = Java.array('[B', Array(8).fill(0));
        try { HID.method('sendReport', '(Landroid/bluetooth/BluetoothDevice;I[B)Z')(hid, host, 0, empty); }
        finally { Java.release(empty); }
        HID.method('disconnect', '(Landroid/bluetooth/BluetoothDevice;)Z')(hid, host);
      }
      this.set('host', 'Landroid/bluetooth/BluetoothDevice;', null);
      this.set('status', 'Ljava/lang/String;', 'Disconnected.');
    } finally { if (hid) Java.release(hid); if (trying) Java.release(trying); if (host) Java.release(host); }
  }
  clearCandidates() {
    const list = this.get('candidates', 'Ljava/util/ArrayList;');
    try { Java.type('java/util/ArrayList').method('clear', '()V')(list); }
    finally { Java.release(list); }
    this.set('candidatesNeeded', 'Z', false);
  }
  retryAfterPair(device) {
    const retry = this.postPair;
    if (!retry || retry.address !== Device.method('getAddress','()Ljava/lang/String;')(device)) return false;
    const delays = [2000, 5000, 10000];
    if (retry.count === delays.length) { this.postPair = null; return false; }
    retry.at = Date.now() + delays[retry.count++];
    this.set('status', 'Ljava/lang/String;', 'Paired. Retrying keyboard connection…');
    return true;
  }
  register() {
    if (this.postPair?.at && Date.now() >= this.postPair.at && this.get('registered','Z')) {
      this.postPair.at = 0;
      this.reconnect();
    }
    if (this.pendingBond) {
      const adapter=this.get('adapter','Landroid/bluetooth/BluetoothAdapter;');
      let device;
      try {
        if (adapter) {
          device=Java.type('android/bluetooth/BluetoothAdapter').method('getRemoteDevice','(Ljava/lang/String;)Landroid/bluetooth/BluetoothDevice;')(adapter,this.pendingBond.address);
          const state=Device.method('getBondState','()I')(device);
          if (state===11) this.pendingBond.observed=true;
          if (state===12) {
            this.postPair = {address:this.pendingBond.address, count:0, at:0};
            this.pendingBond=null;
            if(this.get('registered','Z')) this.reconnect();
          }
          else if ((state===10 && this.pendingBond.observed) || Date.now()>this.pendingBond.deadline) { this.pendingBond=null; this.set('status','Ljava/lang/String;','Pairing failed.'); }
        }
      } finally { if(device) Java.release(device); if(adapter) Java.release(adapter); }
    }
    if (this.rejected || this.get('registered', 'Z') || this.get('registering', 'Z') || this.get('closed', 'Z')) return;
    const hid = this.get('hid', 'Landroid/bluetooth/BluetoothHidDevice;');
    if (!hid) return;
    this.set('registering', 'Z', true);
    let settings, executor, data, callback;
    try {
      data = Java.array('[B', descriptor);
      settings = Java.type('android/bluetooth/BluetoothHidDeviceAppSdpSettings').constructor(
        '(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;B[B)V')(this.name, 'Shared text', 'Thing Control', 0x40, data);
      executor = Java.type('android/app/Activity').method('getMainExecutor', '()Ljava/util/concurrent/Executor;')(this.host);
      callback = Java.subclass('android/bluetooth/BluetoothHidDevice$Callback', {
        onAppStatusChanged:(device, registered) => { try { this.appStatus(registered); } finally { if (device) Java.release(device); } },
        onConnectionStateChanged:(device, state) => { try { this.connection(device, state); } finally { if (device) Java.release(device); } },
      });
      const accepted = HID.method('registerApp', '(Landroid/bluetooth/BluetoothHidDeviceAppSdpSettings;Landroid/bluetooth/BluetoothHidDeviceAppQosSettings;Landroid/bluetooth/BluetoothHidDeviceAppQosSettings;Ljava/util/concurrent/Executor;Landroid/bluetooth/BluetoothHidDevice$Callback;)Z')
        (hid, settings, null, null, executor, callback);
      if (accepted) { this.callbacks.push(callback); callback = null; }
      else { this.rejected = true; this.set('registering', 'Z', false); this.set('status', 'Ljava/lang/String;', 'Could not register the Bluetooth keyboard.'); }
    } catch (error) {
      this.set('registering', 'Z', false);
      throw error;
    } finally {
      if (callback) Java.release(callback);
      if (executor) Java.release(executor);
      if (settings) Java.release(settings);
      if (data) Java.release(data);
      Java.release(hid);
    }
  }
  appStatus(registered) {
    this.set('registering', 'Z', false);
    this.set('registered', 'Z', registered);
    if (registered) {
      this.set('status', 'Ljava/lang/String;', 'Ready to connect.');
      if (!this.pendingBond) this.reconnect();
      return;
    }
    this.set('trying', 'Landroid/bluetooth/BluetoothDevice;', null);
    this.clearCandidates();
    const interrupted = this.get('busy', 'Z');
    if (interrupted) {
      this.set('typingGeneration', 'I', this.get('typingGeneration', 'I') + 1);
      this.set('sending', '[B', null);
      this.set('busy', 'Z', false);
    }
    this.set('host', 'Landroid/bluetooth/BluetoothDevice;', null);
    this.set('focused', 'Z', false);
    this.set('status', 'Ljava/lang/String;', interrupted ? 'Keyboard paused during typing; send the code again.' : 'Keyboard paused; reconnecting when visible.');
  }
  reconnect() {
    const host = this.get('host', 'Landroid/bluetooth/BluetoothDevice;');
    const trying = this.get('trying', 'Landroid/bluetooth/BluetoothDevice;');
    try {
      if (host || trying) return;
      this.clearCandidates();
      this.set('candidatesNeeded', 'Z', true);
    } finally { if (host) Java.release(host); if (trying) Java.release(trying); }
  }
  connection(device, state) {
    const trying = this.get('trying', 'Landroid/bluetooth/BluetoothDevice;');
    const host = this.get('host', 'Landroid/bluetooth/BluetoothDevice;');
    const hid = this.get('hid', 'Landroid/bluetooth/BluetoothHidDevice;');
    try {
      if (state === 2) {
        if ((trying && !equal(trying, device)) || (host && !equal(host, device))) {
          if (hid) HID.method('disconnect', '(Landroid/bluetooth/BluetoothDevice;)Z')(hid, device);
          return;
        }
        this.pendingBond=null;
        this.postPair=null;
        this.set('trying', 'Landroid/bluetooth/BluetoothDevice;', null);
        this.clearCandidates();
        const preferences = Java.type('android/app/Activity').method('getPreferences', '(I)Landroid/content/SharedPreferences;')(this.host, 0);
        const editor = Java.type('android/content/SharedPreferences').method('edit', '()Landroid/content/SharedPreferences$Editor;')(preferences);
        try {
          const address = Device.method('getAddress', '()Ljava/lang/String;')(device);
          const returned = Java.type('android/content/SharedPreferences$Editor').method('putString', '(Ljava/lang/String;Ljava/lang/String;)Landroid/content/SharedPreferences$Editor;')(editor, 'host', address);
          Java.release(returned);
          Java.type('android/content/SharedPreferences$Editor').method('apply', '()V')(editor);
        } finally { Java.release(editor); Java.release(preferences); }
        this.set('host', 'Landroid/bluetooth/BluetoothDevice;', device);
        this.set('status', 'Ljava/lang/String;', 'Connected to ' + (computerName(device) || 'computer'));
      } else if (state === 0) {
        if (equal(device, trying)) {
          this.set('trying', 'Landroid/bluetooth/BluetoothDevice;', null);
          if (Device.method('getBondState','()I')(device)===11) {
            this.pendingBond={address:Device.method('getAddress','()Ljava/lang/String;')(device), deadline:Date.now()+60000, observed:true};
            this.set('status','Ljava/lang/String;','Pairing in progress…');
            return;
          }
          if (!this.retryAfterPair(device)) this.nextComputer();
          return;
        }
        if (host && !equal(host, device)) return;
        this.set('host', 'Landroid/bluetooth/BluetoothDevice;', null);
        this.set('status', 'Ljava/lang/String;', this.get('busy', 'Z') ? 'Disconnected during typing; share the code again.' : 'Disconnected.');
        this.set('typingGeneration', 'I', this.get('typingGeneration', 'I') + 1);
        this.set('sending', '[B', null);
        this.set('busy', 'Z', false);
      } else this.set('status', 'Ljava/lang/String;', 'Connecting…');
    } finally { if (trying) Java.release(trying); if (host) Java.release(host); if (hid) Java.release(hid); }
  }
  nextComputer() {
    const hid = this.get('hid', 'Landroid/bluetooth/BluetoothHidDevice;');
    const host = this.get('host', 'Landroid/bluetooth/BluetoothDevice;');
    const candidates = this.get('candidates', 'Ljava/util/ArrayList;');
    let device;
    try {
      if (this.get('closed', 'Z') || !hid || !this.get('registered', 'Z') || host) return;
      const list = Java.type('java/util/ArrayList');
      while (!list.method('isEmpty', '()Z')(candidates)) {
        device = list.method('remove', '(I)Ljava/lang/Object;')(candidates, 0);
        this.set('trying', 'Landroid/bluetooth/BluetoothDevice;', device);
        this.set('status', 'Ljava/lang/String;', 'Connecting to ' + (computerName(device) || 'computer') + '…');
        // A new bond may still be discovering services. Android reports the
        // outcome through onConnectionStateChanged when the profile is ready.
        if (HID.method('connect', '(Landroid/bluetooth/BluetoothDevice;)Z')(hid, device)) return;
        this.set('trying', 'Landroid/bluetooth/BluetoothDevice;', null);
        if (this.retryAfterPair(device)) return;
        Java.release(device);
        device = null;
      }
      this.set('status', 'Ljava/lang/String;', 'No paired computer connected.');
    } finally {
      if (device) Java.release(device);
      if (candidates) Java.release(candidates);
      if (host) Java.release(host);
      if (hid) Java.release(hid);
    }
  }
  close() {
    this.disconnect();
    this.set('closed', 'Z', true);
    const hid = this.get('hid', 'Landroid/bluetooth/BluetoothHidDevice;');
    const adapter = this.get('adapter', 'Landroid/bluetooth/BluetoothAdapter;');
    try {
      if (hid) {
        HID.method('unregisterApp', '()Z')(hid);
        if (adapter) Java.type('android/bluetooth/BluetoothAdapter').method('closeProfileProxy', '(ILandroid/bluetooth/BluetoothProfile;)V')(adapter, 19, hid);
        this.set('hid', 'Landroid/bluetooth/BluetoothHidDevice;', null);
      }
    } finally { if (hid) Java.release(hid); if (adapter) Java.release(adapter); }
    this.service.close();
    for (const callback of this.callbacks) Java.release(callback);
    this.callbacks = [];
  }
}
