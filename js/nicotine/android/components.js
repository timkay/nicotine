import { Java } from '../../jni/java.js';

const Context = Java.type('android/content/Context');
const Activity = Java.type('android/app/Activity');
const Intent = Java.type('android/content/Intent');

// Keep explicit intents inside the calling package. Android's fluent setters
// return their own JNI references even when the Java object is unchanged.
function withComponent(context, className, run) {
  const intent = Intent.constructor('()V')();
  try {
    const packageName = Context.method('getPackageName', '()Ljava/lang/String;')(context);
    Java.release(Intent.method('setClassName', '(Ljava/lang/String;Ljava/lang/String;)Landroid/content/Intent;')(
      intent, packageName, className));
    run(intent);
  } finally { Java.release(intent); }
}

export function startForegroundService(context, className, action) {
  withComponent(context, className, intent => {
    Java.release(Intent.method('setAction', '(Ljava/lang/String;)Landroid/content/Intent;')(intent, action));
    const component = Context.method('startForegroundService', '(Landroid/content/Intent;)Landroid/content/ComponentName;')(context, intent);
    if (component) Java.release(component);
  });
}

export function startActivityInNewTask(context, className, flags = {}) {
  withComponent(context, className, intent => {
    for (const [name, value] of Object.entries(flags)) {
      if (typeof value !== 'boolean') throw Error('Expected a boolean activity flag: ' + name);
      Java.release(Intent.method('putExtra', '(Ljava/lang/String;Z)Landroid/content/Intent;')(intent, name, value));
    }
    const newTask = Intent.staticField('FLAG_ACTIVITY_NEW_TASK', 'I')();
    Java.release(Intent.method('addFlags', '(I)Landroid/content/Intent;')(intent, newTask));
    Context.method('startActivity', '(Landroid/content/Intent;)V')(context, intent);
  });
}

export function finishAndRemoveTask(activity) {
  Activity.method('finishAndRemoveTask', '()V')(activity);
}

export function requestNotifications(activity, requestCode) {
  const sdk = Java.type('android/os/Build$VERSION').staticField('SDK_INT', 'I')();
  const permission = 'android.permission.POST_NOTIFICATIONS';
  if (sdk < 33 || Context.method('checkSelfPermission', '(Ljava/lang/String;)I')(activity, permission) === 0) return;
  const permissions = Java.array('[Ljava/lang/String;', [permission]);
  try { Activity.method('requestPermissions', '([Ljava/lang/String;I)V')(activity, permissions, requestCode); }
  finally { Java.release(permissions); }
}

export function globalSettingInt(context, name, fallback) {
  const resolver = Context.method('getContentResolver', '()Landroid/content/ContentResolver;')(context);
  try {
    return Java.type('android/provider/Settings$Global')
      .staticMethod('getInt', '(Landroid/content/ContentResolver;Ljava/lang/String;I)I')(resolver, name, fallback);
  } finally { Java.release(resolver); }
}
