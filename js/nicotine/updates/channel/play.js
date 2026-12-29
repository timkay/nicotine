// Play's in-app update Binder protocol (app-update 2.1). This interface is
// version-sensitive. Never infer eligibility from a website or cached offer.
import {Java} from '../../../jni/java.js';
import {bundleReply} from '../../../jni/binder.js';

const store = 'com.android.vending';
const service = 'com.google.android.play.core.appupdate.protocol.IAppUpdateService';
const action = 'com.google.android.play.core.install.BIND_UPDATE_SERVICE';
const signingDigest = 'f0fd6c5b410f25cb25c3b53346c8972fae30f8ee7411df910480ad6b2d60db83';
const type = Java.type;

function installedPackages(name) {
  const manager = type('android/content/Context').method('getPackageManager','()Landroid/content/pm/PackageManager;')(Java.host);
  const info = type('android/content/pm/PackageInfo');
  const lookup = type('android/content/pm/PackageManager').method('getPackageInfo','(Ljava/lang/String;I)Landroid/content/pm/PackageInfo;');
  const refs = [manager];
  function keep(value) { if (value) refs.push(value); return value; }
  try {
    const app = keep(lookup(manager,name,0));
    // GET_SIGNATURES returns the original signer across certificate rotations
    // and is available on Android 8. Accept only the production Play signer.
    const play = keep(lookup(manager,store,64));
    const signatures = keep(info.field('signatures','[Landroid/content/pm/Signature;')(play));
    const certs = Java.elements('[Landroid/content/pm/Signature;',signatures);
    refs.push(...certs);
    if (certs.length !== 1) throw Error('Unexpected Play Store signer count.');
    const bytes = keep(type('android/content/pm/Signature').method('toByteArray','()[B')(certs[0]));
    const hash = type('java/security/MessageDigest');
    const sha = keep(hash.staticMethod('getInstance','(Ljava/lang/String;)Ljava/security/MessageDigest;')('SHA-256'));
    const digest = keep(hash.method('digest','([B)[B')(sha,bytes));
    const hex = Array.from(Java.elements('[B',digest), b=>(b&255).toString(16).padStart(2,'0')).join('');
    if (hex !== signingDigest) throw Error('Could not verify the Play Store signer.');
    const application = keep(info.field('applicationInfo','Landroid/content/pm/ApplicationInfo;')(play));
    return {uid:type('android/content/pm/ApplicationInfo').field('uid','I')(application),
      version:info.field('versionCode','I')(app)};
  } finally { for (const ref of refs) Java.release(ref); }
}

export function writeUpdateRequest(data, packageName, version, callback) {
  const parcel = type('android/os/Parcel'), bundle = type('android/os/Bundle');
  const args = bundle.constructor('()V')();
  try {
    const put = bundle.method('putInt','(Ljava/lang/String;I)V');
    put(args,'playcore.version.code',11004);
    put(args,'playcore_version_code',11004);
    put(args,'app.version.code',version);
    bundle.method('putString','(Ljava/lang/String;Ljava/lang/String;)V')(args,'package.name',packageName);
    parcel.method('writeInterfaceToken','(Ljava/lang/String;)V')(data,service);
    parcel.method('writeString','(Ljava/lang/String;)V')(data,packageName);
    parcel.method('writeInt','(I)V')(data,1); // non-null AIDL Bundle
    parcel.method('writeBundle','(Landroid/os/Bundle;)V')(data,args);
    parcel.method('writeStrongBinder','(Landroid/os/IBinder;)V')(data,callback);
  } finally { Java.release(args); }
}

function request(remote, channel, version, callback) {
  const parcel = type('android/os/Parcel');
  const data = parcel.staticMethod('obtain','()Landroid/os/Parcel;')();
  try {
    writeUpdateRequest(data,channel.packageName,version,callback);
    // requestUpdateInfo, one-way. No download or install transaction.
    if (!type('android/os/IBinder').method('transact','(ILandroid/os/Parcel;Landroid/os/Parcel;I)Z')
      (remote,2,data,null,1)) throw Error('Google Play declined the update request.');
  } finally { parcel.method('recycle','()V')(data); Java.release(data); }
}

export function readOffer(result, channel, installed) {
  const get = type('android/os/Bundle').method('getInt','(Ljava/lang/String;I)I');
  const error = get(result,'error.code',-2);
  if (error) throw Error('Google Play update check failed (' + error + ').');
  const availability = get(result,'update.availability',0);
  if (availability === 1) return null;
  if (availability !== 2 && availability !== 3) throw Error('Google Play update availability is unknown.');
  const code = get(result,'version.code',0);
  if (code <= installed) throw Error('Invalid Google Play update version.');
  return {kind:'store',channel:channel.channel,packageName:channel.packageName,
    url:channel.url,version:'Build ' + code};
}

export function startPlayCheck() {
  const channel = this;
  const {uid,version} = installedPackages(channel.packageName);
  const context = type('android/content/Context'), intentType = type('android/content/Intent');
  const reply = bundleReply(service + 'Callback',2,uid);
  const deadline = Date.now() + 15000;
  let connection, bound = false, closed = false, failure;
  function cancel() {
    if (closed) return;
    closed = true;
    try {
      if (bound) context.method('unbindService','(Landroid/content/ServiceConnection;)V')(Java.host,connection.object);
    } finally { connection?.close(); reply.close(); }
  }
  try {
    connection = Java.proxy(['android/content/ServiceConnection'],(method,component,remote)=>{
      try {
        if (closed) return;
        if (method !== 'onServiceConnected') throw Error('Google Play update service disconnected.');
        request(remote,channel,version,reply.object);
      } catch (error) { failure = error; }
      finally { if (component) Java.release(component); if (remote) Java.release(remote); }
    });
    const intent = intentType.constructor('(Ljava/lang/String;)V')(action);
    try {
      Java.release(intentType.method('setPackage','(Ljava/lang/String;)Landroid/content/Intent;')(intent,store));
      bound = context.method('bindService','(Landroid/content/Intent;Landroid/content/ServiceConnection;I)Z')
        (Java.host,intent,connection.object,1);
      if (!bound) throw Error('Google Play update service is unavailable.');
    } finally { Java.release(intent); }
  } catch (error) { cancel(); throw error; }
  return {cancel, poll() {
    if (closed) return;
    const result = reply.poll();
    if (result) {
      try { return readOffer(result,channel,version); }
      finally { Java.release(result); }
    }
    if (failure) throw failure;
    if (Date.now() >= deadline) throw Error('Google Play update check timed out.');
  }};
}
