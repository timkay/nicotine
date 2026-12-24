import {computerName} from './computer-name.js';
import {Java} from '../../../jni/java.js';


const type = name => Java.type(name);
const Activity = type('android/app/Activity');
const Context = type('android/content/Context');
const Adapter = type('android/bluetooth/BluetoothAdapter');
const Device = type('android/bluetooth/BluetoothDevice');

// Discovery is optional: already paired computers remain usable if denied.
export class ComputerDiscovery {
  constructor(host, filter) { this.filter = filter; this.host=host; this.discovered=new Map(); this.receiver=null; this.requested=false; this.started=false; }
  permission() { return type('android/os/Build$VERSION').staticField('SDK_INT','I')() < 31 ? 'android.permission.ACCESS_FINE_LOCATION' : 'android.permission.BLUETOOTH_SCAN'; }
  open(select) {
    if (this.dialog) this.close();
    this.discovered.clear();
    this.started = false;
    this.requested = false;
    this.addresses = [];
    this.listKey = '';
    const builderType = type('android/app/AlertDialog$Builder');
    const builder = builderType.constructor('(Landroid/content/Context;)V')(this.host);
    const layout = type('android/R$layout').staticField('select_dialog_item', 'I')();
    this.list = type('android/widget/ArrayAdapter').constructor('(Landroid/content/Context;I)V')(this.host, layout);
    this.listener = Java.proxy(['android/content/DialogInterface$OnClickListener'], (method, dialog, index) => {
      Java.release(dialog);
      const address = this.addresses[index];
      if (address) {
        this.stopScan();
        select(address);
      }
    });
    try {
      Java.release(builderType.method('setTitle', '(Ljava/lang/CharSequence;)Landroid/app/AlertDialog$Builder;')(builder, 'Searching for computers…'));
      Java.release(builderType.method('setAdapter', '(Landroid/widget/ListAdapter;Landroid/content/DialogInterface$OnClickListener;)Landroid/app/AlertDialog$Builder;')(builder, this.list, this.listener.object));
      Java.release(builderType.method('setNegativeButton', '(Ljava/lang/CharSequence;Landroid/content/DialogInterface$OnClickListener;)Landroid/app/AlertDialog$Builder;')(builder, 'Close', null));
      this.dialog = builderType.method('show', '()Landroid/app/AlertDialog;')(builder);
    } finally { Java.release(builder); }
  }
  poll(adapter, bonded) {
    if (!this.dialog) return;
    const dialog = type('android/app/AlertDialog');
    if (!dialog.method('isShowing', '()Z')(this.dialog)) { this.close(); return; }
    let title = 'Searching for computers…';
    if (!adapter || !Adapter.method('isEnabled', '()Z')(adapter)) title = 'Turn on Bluetooth to find computers';
    else if (Activity.method('checkSelfPermission','(Ljava/lang/String;)I')(this.host,this.permission())!==0) {
      title = 'Nearby device permission required';
      if (!this.requested) {
        this.requested=true;
        const permissions=Java.array('[Ljava/lang/String;',[this.permission()]);
        try { Activity.method('requestPermissions','([Ljava/lang/String;I)V')(this.host,permissions,803); }
        finally { Java.release(permissions); }
      }
    } else {
      if (!this.started) {
        this.listen();
        this.started = true;
        const service = type('android/bluetooth/BluetoothAdapter');
        this.adapter = service.staticMethod('getDefaultAdapter', '()Landroid/bluetooth/BluetoothAdapter;')();
        this.scanAccepted = service.method('startDiscovery', '()Z')(adapter);
      }
      const candidates = this.filter([...this.discovered.values()].filter(device =>
        device.name && !bonded.some(paired => paired.address === device.address)));
      const key = JSON.stringify(candidates);
      if (key !== this.listKey) {
        this.listKey = key;
        this.addresses = candidates.map(device => device.address);
        const list = type('android/widget/ArrayAdapter');
        list.method('clear', '()V')(this.list);
        for (const device of candidates) list.method('add', '(Ljava/lang/Object;)V')(this.list, device.name);
      }
      if (!this.scanAccepted) title = 'Could not start Bluetooth scan';
      else if (this.finished) title = candidates.length ? 'Choose a computer' : 'No nearby computers found';
    }
    if (title !== this.title) {
      dialog.method('setTitle', '(Ljava/lang/CharSequence;)V')(this.dialog, title);
      this.title = title;
    }
  }
  stopScan() {
    if (this.adapter) {
      if (this.scanAccepted && !this.finished) Adapter.method('cancelDiscovery', '()Z')(this.adapter);
      Java.release(this.adapter);
      this.adapter = null;
    }
  }
  listen() {
    const executor=Activity.method('getMainExecutor','()Ljava/util/concurrent/Executor;')(this.host);
    let filter, receiver;
    try {
      receiver=Java.subclassAsync('android/content/BroadcastReceiver',executor,{onReceive:(context,intent)=>{
        try {
          const action = type('android/content/Intent').method('getAction','()Ljava/lang/String;')(intent);
          if (action === 'android.bluetooth.adapter.action.DISCOVERY_FINISHED') { this.finished = true; return; }
          const device=type('android/content/Intent').method('getParcelableExtra','(Ljava/lang/String;)Landroid/os/Parcelable;')(intent,'android.bluetooth.device.extra.DEVICE');
          if (device) try {
            const address=Device.method('getAddress','()Ljava/lang/String;')(device);
            if (action === 'android.bluetooth.device.action.NAME_CHANGED' && !this.discovered.has(address)) return;
            const announced = type('android/content/Intent').method('getStringExtra', '(Ljava/lang/String;)Ljava/lang/String;')(intent, 'android.bluetooth.device.extra.NAME');
            const name = computerName(device, announced) || this.discovered.get(address)?.name;
            const classification=Device.method('getBluetoothClass','()Landroid/bluetooth/BluetoothClass;')(device);
            try { this.discovered.set(address,{address,name,majorClass:classification ? type('android/bluetooth/BluetoothClass').method('getMajorDeviceClass','()I')(classification) : null}); }
            finally { if(classification) Java.release(classification); }
          } finally { Java.release(device); }
        } finally { if(context) Java.release(context); if(intent) Java.release(intent); }
      }});
      filter=type('android/content/IntentFilter').constructor('(Ljava/lang/String;)V')('android.bluetooth.device.action.FOUND');
      type('android/content/IntentFilter').method('addAction','(Ljava/lang/String;)V')(filter, 'android.bluetooth.adapter.action.DISCOVERY_FINISHED');
      type('android/content/IntentFilter').method('addAction','(Ljava/lang/String;)V')(filter, 'android.bluetooth.device.action.NAME_CHANGED');
      const sdk=type('android/os/Build$VERSION').staticField('SDK_INT','I')();
      const sticky=sdk>=33 ? Context.method('registerReceiver','(Landroid/content/BroadcastReceiver;Landroid/content/IntentFilter;I)Landroid/content/Intent;')(this.host,receiver,filter,2) : Context.method('registerReceiver','(Landroid/content/BroadcastReceiver;Landroid/content/IntentFilter;)Landroid/content/Intent;')(this.host,receiver,filter);
      if(sticky) Java.release(sticky);
      this.receiver=receiver; receiver=null;
    } finally { if(receiver) Java.release(receiver); if(filter) Java.release(filter); Java.release(executor); }
  }
  close() {
    this.stopScan();
    if (this.dialog) {
      type('android/app/AlertDialog').method('dismiss', '()V')(this.dialog);
      Java.release(this.dialog);
      Java.release(this.list);
      this.listener.close();
      this.dialog = null;
      this.finished = false;
      this.title = '';
    }
    if (!this.receiver) return;
    Context.method('unregisterReceiver','(Landroid/content/BroadcastReceiver;)V')(this.host,this.receiver);
    Java.release(this.receiver); this.receiver=null;
  }
}
