import { Java } from '../../jni/java.js';
import { OfflineSpeech } from '../../vosk/android.js';
import { ListeningAudio } from './audio.js';

const Activity = Java.type('android/app/Activity');
const permission = 'android.permission.RECORD_AUDIO';

export class Speech {
  constructor(app) {
    this.app = app;
    this.audio = new ListeningAudio();
    this.wanted = false;
    this.capturing = false;
    this.waitingPermission = false;
  }

  status(message) {
    this.app.listening = this.wanted && this.capturing && !this.waitingPermission && !this.finishing;
    this.app.status = message;
    this.app.send();
  }

  setPhrases(phrases) {
    this.phrases=JSON.stringify(phrases);
    if (this.worker) OfflineSpeech.method('setGrammar','(Ljava/lang/String;)V')(this.worker,this.phrases);
  }

  permitted() { return Activity.method('checkSelfPermission', '(Ljava/lang/String;)I')(Java.host, permission) === 0; }

  start() {
    this.stop();
    this.wanted = true;
    this.app.beginUtterance();
    if (!this.permitted()) {
      this.waitingPermission = true;
      this.permissionDeadline = Date.now() + 120000;
      this.status('Allow microphone access to start listening.');
      const permissions = Java.array('[Ljava/lang/String;', [permission]);
      try { Activity.method('requestPermissions', '([Ljava/lang/String;I)V')(Java.host, permissions, 704); }
      catch (error) { this.stop(error.message); }
      finally { Java.release(permissions); }
      return;
    }
    this.status('Starting offline speech…');
    this.tick();
  }

  tick() {
    if (!this.wanted) return;
    if (this.waitingPermission) {
      if (!this.permitted()) {
        const denied = Activity.method('shouldShowRequestPermissionRationale', '(Ljava/lang/String;)Z')(Java.host, permission);
        const focused = Activity.method('hasWindowFocus', '()Z')(Java.host);
        if (denied && focused) {
          this.stop('Microphone permission was denied. Tap Start to try again.');
          return;
        }
        if (Date.now() > this.permissionDeadline) this.stop('Microphone permission is required. Tap Start to try again.');
        return;
      }
      this.waitingPermission = false;
    }
    try {
      if (!this.worker) this.worker = OfflineSpeech.constructor('(Landroid/content/Context;Ljava/lang/String;)V')(Java.host,this.phrases || '');
      const events = JSON.parse(OfflineSpeech.method('poll', '()Ljava/lang/String;')(this.worker));
      for (const event of events) {
        if (event.type === 'error') { this.stop(event.text); break; }
        if (event.type === 'finished') { this.stop(this.finishStatus); break; }
        if (event.type === 'capture') {
          this.capturing = event.text === 'active';
          this.status(this.capturing ? 'Listening offline…' : 'Microphone unavailable or silenced by Android.');
        } else if (event.type === 'status') this.status(event.text);
        else if (event.type === 'partial' || event.type === 'final') {
          // Empty results must not erase the previous visible transcription.
          if (event.text) this.app.heard(event.text,event.type === 'final');
          if (event.type === 'final') this.app.beginUtterance();
        }
      }
    } catch (error) { this.stop(error.message); }
  }

  finish(message = 'Stopped') {
    if (!this.worker || this.waitingPermission) { this.stop(); return; }
    this.finishing = true;
    this.finishStatus = message;
    OfflineSpeech.method('finish', '()V')(this.worker);
    this.status('Finishing transcription…');
  }

  stop(message = 'Stopped') {
    this.wanted = false;
    this.capturing = false;
    this.waitingPermission = false;
    this.finishing = false;
    try {
      if (this.worker) {
        try { OfflineSpeech.method('stop', '()V')(this.worker); }
        finally { Java.release(this.worker); this.worker = null; }
      }
    } finally { this.audio.close(); }
    this.status(message);
  }

  chime() {
    if (!this.wanted) return;
    try { this.audio.chime(); }
    catch (error) { this.app.status = 'Detected; sound unavailable: ' + error.message; }
  }

  close() { this.stop(); }
}
