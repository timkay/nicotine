import {Java} from '../../../jni/java.js';

const activity = Java.type('android/app/Activity');
const intentType = Java.type('android/content/Intent');
const object = Java.type('java/lang/Object');

// Consume the intent so resuming the activity cannot send the same text twice.
export function receiveShare(host, initial, foregroundBeforeResume, accept) {
  const intent = activity.method('getIntent', '()Landroid/content/Intent;')(host);
  if (!intent) return false;
  let text, referrer;
  try {
    if (intentType.method('getAction', '()Ljava/lang/String;')(intent) !== 'android.intent.action.SEND') return false;
    text = intentType.method('getCharSequenceExtra', '(Ljava/lang/String;)Ljava/lang/CharSequence;')
      (intent, 'android.intent.extra.TEXT');
    const content = text == null ? '' : typeof text === 'string' ? text : object.method('toString', '()Ljava/lang/String;')(text);
    referrer = activity.method('getReferrer', '()Landroid/net/Uri;')(host);
    const source = referrer ? Java.type('android/net/Uri').method('getHost', '()Ljava/lang/String;')(referrer) : '';
    const packageName = activity.method('getPackageName', '()Ljava/lang/String;')(host);
    const fromThisApp = (!initial && foregroundBeforeResume) || source === packageName;
    const returned = intentType.method('setAction', '(Ljava/lang/String;)Landroid/content/Intent;')(intent, null);
    Java.release(returned);
    accept(content, !fromThisApp);
    return true;
  } finally {
    if (text && typeof text !== 'string') Java.release(text);
    if (referrer) Java.release(referrer);
    Java.release(intent);
  }
}
