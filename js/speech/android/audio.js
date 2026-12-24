import { Java } from '../../jni/java.js';

const ToneGenerator = Java.type('android/media/ToneGenerator');

// Only a new wake-phrase match calls chime. Microphone events produce no sound.
export class ListeningAudio {
  chime() {
    if (!this.tone) {
      const notification = Java.type('android/media/AudioManager').staticField('STREAM_NOTIFICATION', 'I')();
      this.tone = ToneGenerator.constructor('(II)V')(notification, 45);
    }
    const acknowledgement = ToneGenerator.staticField('TONE_PROP_ACK', 'I')();
    ToneGenerator.method('startTone', '(II)Z')(this.tone, acknowledgement, 180);
  }

  close() {
    if (!this.tone) return;
    try { ToneGenerator.method('release', '()V')(this.tone); }
    finally { Java.release(this.tone); this.tone = null; }
  }
}
