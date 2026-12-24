import {Java} from '../../../jni/java.js';
import {Worker} from '../../android/worker.js';

const maximum = 40 + 1024 * 1024 + 16;
const intentType = Java.type('android/content/Intent');
const activityType = Java.type('android/app/Activity');

function documentName(host, uri) {
  const context = Java.type('android/content/Context');
  const resolver = context.method('getContentResolver', '()Landroid/content/ContentResolver;')(host);
  let cursor = null;
  try {
    cursor = Java.type('android/content/ContentResolver').method('query', '(Landroid/net/Uri;[Ljava/lang/String;Ljava/lang/String;[Ljava/lang/String;Ljava/lang/String;)Landroid/database/Cursor;')(resolver, uri, null, null, null, null);
    if (cursor) {
      const type = Java.type('android/database/Cursor');
      const column = type.method('getColumnIndex', '(Ljava/lang/String;)I')(cursor, '_display_name');
      if (column >= 0 && type.method('moveToFirst', '()Z')(cursor)) {
        return String(type.method('getString', '(I)Ljava/lang/String;')(cursor, column));
      }
    }
    return String(Java.type('android/net/Uri').method('getLastPathSegment', '()Ljava/lang/String;')(uri) || '').split('/').pop() || 'Selected backup';
  } finally {
    if (cursor) { Java.type('android/database/Cursor').method('close', '()V')(cursor); Java.release(cursor); }
    Java.release(resolver);
  }
}

export class Backup {
  constructor(host, filename = "backup.bin") { this.filename = filename; this.host = host; this.nextRequest = 20000; this.retired = []; this.result = ''; }
  get busy() { return !!this.current; }
  get hasRestore() { return !!this.current?.ready; }
  get restoreName() { return this.hasRestore ? this.current.name : ''; }
  start(exporting, document = null) {
    if (this.current) throw Error('A backup operation is already in progress.');
    if (document && document.length > maximum) throw Error('Backup is too large.');
    this.result = '';
    const request = this.nextRequest++;
    if (this.nextRequest > 60000) this.nextRequest = 20000;
    this.current = {request, exporting, document:document && [...document]};
    const action = exporting ? 'android.intent.action.CREATE_DOCUMENT' : 'android.intent.action.OPEN_DOCUMENT';
    const intent = intentType.constructor('(Ljava/lang/String;)V')(action);
    try {
      let returned = intentType.method('addCategory', '(Ljava/lang/String;)Landroid/content/Intent;')(intent, 'android.intent.category.OPENABLE');
      Java.release(returned);
      returned = intentType.method('setType', '(Ljava/lang/String;)Landroid/content/Intent;')(intent, 'application/octet-stream');
      Java.release(returned);
      if (exporting) {
        returned = intentType.method('putExtra', '(Ljava/lang/String;Ljava/lang/String;)Landroid/content/Intent;')
          (intent, 'android.intent.extra.TITLE', this.filename);
        Java.release(returned);
      }
      activityType.method('startActivityForResult', '(Landroid/content/Intent;I)V')(this.host, intent, request);
    } catch (error) {
      this.finish('error:No document picker is available.');
      throw error;
    } finally { Java.release(intent); }
  }
  activityResult(request, result, intent) {
    const job = this.current;
    if (!job || request !== job.request) return false;
    if (result !== -1 || !intent) { this.finish('Backup cancelled.'); return true; }
    const uri = intentType.method('getData', '()Landroid/net/Uri;')(intent);
    if (!uri) { this.finish('Backup cancelled.'); return true; }
    try {
      if (!job.exporting) {
        job.name = documentName(this.host, uri);
      }
      job.worker = new Worker('js/nicotine/secure-input/android/backup-document.js',
        {mode:job.exporting ? 'write' : 'read', bytes:job.document}, [this.host, uri]);
      if (job.document) { job.document.fill(0); job.document = null; }
    } catch (error) { this.finish('error:Could not ' + (job.exporting ? 'save' : 'read') + ' the backup file.'); }
    finally { Java.release(uri); }
    return true;
  }
  poll() {
    this.retired = this.retired.filter(worker => {
      try {
        const bytes = worker.poll();
        if (bytes === undefined) return true;
        bytes?.fill(0);
      } catch (_) { /* Cancelled workers can finish with an exception. */ }
      return false;
    });
    const job = this.current;
    if (!job?.worker) return;
    try {
      const value = job.worker.poll();
      if (value === undefined) return;
      job.worker = null;
      if (job.exporting) this.finish('Encrypted backup saved.');
      else { job.document = value; job.ready = true; }
    } catch (_) { this.finish('error:Could not ' + (job.exporting ? 'save' : 'read') + ' the backup file.'); }
  }
  takeDocument() {
    if (!this.hasRestore) return null;
    const document = this.current.document;
    this.current.document = null;
    this.current.ready = false;
    return document;
  }
  takeResult() { const result = this.result; this.result = ''; return result; }
  finish(message) {
    if (this.current?.document) this.current.document.fill(0);
    this.current = null;
    this.result = message;
  }
  finishRestore(success) {
    if (this.current) this.finish(success ? 'Encrypted backup restored.' :
      'error:Could not restore this backup. Check the file and unlock again before retrying.');
  }
  retire(worker) {
    worker.cancel();
    this.retired.push(worker);
  }
  cancel() {
    if (!this.current) return;
    if (this.current.worker) this.retire(this.current.worker);
    this.finish('Backup cancelled.');
  }
}
