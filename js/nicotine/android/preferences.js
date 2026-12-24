import { Java } from '../../jni/java.js';

const Context = Java.type('android/content/Context');
const Preferences = Java.type('android/content/SharedPreferences');
const Editor = Java.type('android/content/SharedPreferences$Editor');

// Scope a MODE_PRIVATE preference file to one synchronous operation. Callers
// retain their own file name and keys across app updates.
export class SharedPreferences {
  constructor(activity, name) {
    this.handle = Context.method('getSharedPreferences', '(Ljava/lang/String;I)Landroid/content/SharedPreferences;')(activity, name, 0);
  }
  string(key, fallback) {
    return Preferences.method('getString', '(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;')(this.handle, key, fallback);
  }
  boolean(key, fallback) {
    return Preferences.method('getBoolean', '(Ljava/lang/String;Z)Z')(this.handle, key, fallback);
  }
  writeStrings(changes) {
    const editor = Preferences.method('edit', '()Landroid/content/SharedPreferences$Editor;')(this.handle);
    try {
      for (const [key, value] of Object.entries(changes)) {
        const result = Editor.method('putString', '(Ljava/lang/String;Ljava/lang/String;)Landroid/content/SharedPreferences$Editor;')(editor, key, value);
        Java.release(result);
      }
      Editor.method('apply', '()V')(editor);
    } finally { Java.release(editor); }
  }
  close() {
    if (this.handle) Java.release(this.handle);
    this.handle = null;
  }
}
