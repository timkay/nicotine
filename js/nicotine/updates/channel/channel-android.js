import {startPlayCheck} from './play.js';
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
        channel:'google-play', packageName, startCheck:startPlayCheck,
        url:'https://play.google.com/store/apps/details?id=' + packageName,
      };
      if (installer === null || ['com.android.packageinstaller', 'com.google.android.packageinstaller', 'com.android.shell'].includes(installer))
        return {channel:'android-direct', packageName};
      return null;
    } finally { Java.release(manager); }
  } catch (_) { return null; }
}
