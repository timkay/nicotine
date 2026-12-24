import { Java } from '../jni/java.js';

// A separately packaged Android speech provider; no speech code lives in the runtime.
export const OfflineSpeech = Java.type('org/nicotine/vosk/OfflineSpeech');
