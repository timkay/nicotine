import { Java } from '../../jni/java.js';
import { Storage } from '../storage.js';
import { AndroidWindowAdapter } from './window.js';
import { createDrawing } from './drawing.js';

const View = Java.type('android/view/View');
const CanvasView = Java.type('org/nicotine/android/CanvasView');
const Builder = Java.type('android/app/AlertDialog$Builder');
const Dialog = Java.type('android/app/Dialog');
const TextView = Java.type('android/widget/TextView');

export class AndroidBasicAdapter extends AndroidWindowAdapter {
  startupSupported = false;
  createDrawing() { return createDrawing(); }

  runBasic(app) {
    const storage = new Storage();
    const directory = storage.environment('XDG_CONFIG_HOME') + '/nicotine/' + app.id;
    storage.mkdir(directory);
    this.configureStorage?.(app, storage, directory);
    app.nativeTextInput = true;
    app.topmostSupported = false;
    app.openTextEditor = () => this.openEditor(app);
    app.closeTextEditor = () => this.closeDialog();
    app.showThemeDialog = (settings, select) => this.showChoices('Theme', settings.choices.map(item => item.label), index => select(settings.choices[index].value));
    this.canvasCallback = Java.callback((event, ...args) => {
      if (event === 'draw') {
        try { app.draw(...args); } finally { Java.release(args[0]); }
      } else if (event === 'click') app.click(...args);
    });
    this.view = CanvasView.constructor('(Landroid/content/Context;J)V')(this.activity, this.canvasCallback);
    app.requestDraw = () => { if (this.view) View.method('invalidate', '()V')(this.view); };
    app.rescheduleTick = () => { for (const timer of this.timers) this.schedule(timer); };
    this.mount(this.view);
    this.watch(() => { app.tick(); app.pollReload(); }, () => app.tickDelay());
    console.log('Android native Canvas started');
    return new Promise(resolve => { this.closed = resolve; });
  }

  builder(title) {
    const builder = Builder.constructor('(Landroid/content/Context;)V')(this.activity);
    const returned = Builder.method('setTitle', '(Ljava/lang/CharSequence;)Landroid/app/AlertDialog$Builder;')(builder, title);
    Java.release(returned);
    return builder;
  }

  showChoices(title, choices, select) {
    this.closeDialog();
    const builder = this.builder(title);
    const items = Java.array('[Ljava/lang/CharSequence;', choices);
    this.dialogListener = Java.proxy(['android/content/DialogInterface$OnClickListener'], (method, dialog, index) => {
      try { select(index); } finally { Java.release(dialog); this.closeDialog(); }
    });
    const returned = Builder.method('setItems', '([Ljava/lang/CharSequence;Landroid/content/DialogInterface$OnClickListener;)Landroid/app/AlertDialog$Builder;')(builder, items, this.dialogListener.object);
    Java.release(returned); Java.release(items);
    this.dialog = Builder.method('show', '()Landroid/app/AlertDialog;')(builder);
    Java.release(builder);
  }

  openEditor(app) {
    this.closeDialog();
    this.editor = Java.type('android/widget/EditText').constructor('(Landroid/content/Context;)V')(this.activity);
    TextView.method('setSingleLine', '(Z)V')(this.editor, true);
    TextView.method('setHint', '(Ljava/lang/CharSequence;)V')(this.editor, app.editor.placeholder);
    const builder = this.builder('Add target');
    const returned = Builder.method('setView', '(Landroid/view/View;)Landroid/app/AlertDialog$Builder;')(builder, this.editor);
    Java.release(returned);
    this.dialogListener = Java.proxy(['android/content/DialogInterface$OnClickListener'], (method, dialog, button) => {
      Java.release(dialog);
      if (button === -2) app.cancelText();
    });
    for (const [method, text] of [['setPositiveButton', 'Add'], ['setNegativeButton', 'Cancel']]) {
      const result = Builder.method(method, '(Ljava/lang/CharSequence;Landroid/content/DialogInterface$OnClickListener;)Landroid/app/AlertDialog$Builder;')(builder, text, this.dialogListener.object);
      Java.release(result);
    }
    this.dialog = Builder.method('show', '()Landroid/app/AlertDialog;')(builder);
    Java.release(builder);
    // Override the positive button so invalid input does not dismiss the editor.
    this.acceptListener = Java.proxy(['android/view/View$OnClickListener'], (method, view) => {
      Java.release(view);
      const editable = TextView.method('getText', '()Ljava/lang/CharSequence;')(this.editor);
      app.state.edit = Java.type('java/lang/Object').method('toString', '()Ljava/lang/String;')(editable);
      Java.release(editable);
      app.acceptText();
      if (this.editor && app.state.notice)
        TextView.method('setError', '(Ljava/lang/CharSequence;)V')(this.editor, app.state.notice);
    });
    const positive = Java.type('android/app/AlertDialog').method('getButton', '(I)Landroid/widget/Button;')(this.dialog, -1);
    View.method('setOnClickListener', '(Landroid/view/View$OnClickListener;)V')(positive, this.acceptListener.object);
    Java.release(positive);
    this.cancelListener = Java.proxy(['android/content/DialogInterface$OnCancelListener'], (method, dialog) => {
      Java.release(dialog); app.cancelText();
    });
    Dialog.method('setOnCancelListener', '(Landroid/content/DialogInterface$OnCancelListener;)V')(this.dialog, this.cancelListener.object);
    View.method('requestFocus', '()Z')(this.editor);
    const window = Dialog.method('getWindow', '()Landroid/view/Window;')(this.dialog);
    Java.type('android/view/Window').method('setSoftInputMode', '(I)V')(window, 5);
    Java.release(window);
  }

  closeDialog() {
    if (this.dialog) { Dialog.method('dismiss', '()V')(this.dialog); Java.release(this.dialog); this.dialog = null; }
    this.dialogListener?.close(); this.dialogListener = null;
    this.acceptListener?.close(); this.acceptListener = null;
    this.cancelListener?.close(); this.cancelListener = null;
    if (this.editor) { Java.release(this.editor); this.editor = null; }
  }

  close() {
    if (this.disposed) return;
    this.closeDialog();
    this.pause?.();
    this.unmount();
    if (this.view) {
      CanvasView.method('close', '()V')(this.view);
      Java.releaseCallback(this.canvasCallback);
      Java.release(this.view);
      this.view = null;
    }
    super.close();
  }
}
