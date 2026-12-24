import { Java } from '../../../jni/java.js';

// Use the package manager, not the app's name or the website catalog, to
// distinguish a Play installation from a known direct installation.
export function mobileChannel() {
  try {
    const context = Java.type('android/content/Context');
    const manager = context.method('getPackageManager', '()Landroid/content/pm/PackageManager;')(Java.host);
    try {
      const packageName = context.method('getPackageName', '()Ljava/lang/String;')(Java.host);
      const installer = Java.type('android/content/pm/PackageManager')
        .method('getInstallerPackageName', '(Ljava/lang/String;)Ljava/lang/String;')(manager, packageName);
      if (installer === 'com.android.vending') return {
        channel:'google-play', packageName,
        url:'https://play.google.com/store/apps/details?id=' + packageName,
        startCheck: startPlayCheck,
      };
      if (installer === null || ['com.android.packageinstaller', 'com.google.android.packageinstaller', 'com.android.shell'].includes(installer))
        return {channel:'android-direct', packageName};
      return null;
    } finally { Java.release(manager); }
  } catch (_) { return null; }
}

// Ask Play which build this account and device can install. Poll the Task
// from the existing window timer, without blocking or attaching a listener.
function startPlayCheck() {
  const factory = Java.type('com/google/android/play/core/appupdate/AppUpdateManagerFactory');
  const managerType = Java.type('com/google/android/play/core/appupdate/AppUpdateManager');
  const taskType = Java.type('com/google/android/gms/tasks/Task');
  const infoType = Java.type('com/google/android/play/core/appupdate/AppUpdateInfo');
  const manager = factory.staticMethod('create',
    '(Landroid/content/Context;)Lcom/google/android/play/core/appupdate/AppUpdateManager;')(Java.host);
  let task;
  try {
    task = managerType.method('getAppUpdateInfo','()Lcom/google/android/gms/tasks/Task;')(manager);
  } finally { Java.release(manager); }
  const channel = this;
  return {
    poll() {
      if (!taskType.method('isComplete','()Z')(task)) return undefined;
      if (!taskType.method('isSuccessful','()Z')(task)) throw Error('Google Play could not check for updates.');
      const info = taskType.method('getResult','()Ljava/lang/Object;')(task);
      try {
        const availability = infoType.method('updateAvailability','()I')(info);
        if (availability === 1) return null; // UPDATE_NOT_AVAILABLE
        if (availability !== 2 && availability !== 3) throw Error('Google Play update availability is unknown.');
        const code = infoType.method('availableVersionCode','()I')(info);
        if (code <= 0 || infoType.method('packageName','()Ljava/lang/String;')(info) !== channel.packageName)
          throw Error('Invalid Google Play update information.');
        return {kind:'store', channel:channel.channel, packageName:channel.packageName,
          url:channel.url, version:'Build ' + code};
      } finally { Java.release(info); }
    },
    cancel() {
      if (task) Java.release(task);
      task = null;
    },
  };
}
