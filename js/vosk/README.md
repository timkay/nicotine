# Offline Android speech provider

`android.js` exposes the Java worker through generic JNI. `OfflineSpeech.java`
loads Vosk's English model off the UI thread, captures mono 16 kHz PCM using
AudioRecord, and queues partial/final transcripts for main-thread polling.
Stopping or replacing a session releases the microphone and native recognizer.
It makes no network calls, saves no audio, and does not use Android's speech
recognition service or play any sounds. It is foreground continuous recognition,
not a low-power wake-word engine.

The component's `resource.json` pins Vosk Android 0.3.75, JNA 5.18.1, their source
archives, and vosk-model-small-en-us-0.15 by URL and SHA-256. The Android builder
fetches these into `.cache/android/artifacts`, installs the selected ABI's native
libraries beside libnicotine, and includes upstream Java source archives and the
model ZIP as APK assets. The worker expands the model once into private
`files/speech-models/vosk-model-small-en-us-0.15` with a completion marker.
Models/native libraries remain external dependencies of the small `.nic` app;
this provider is installed in the host APK. Changing provider Java/native code
requires an APK update. Phrase matching/UI changes remain OTA bundle updates.

Vosk and this English model: Apache-2.0. JNA: LGPL-2.1-or-later or Apache-2.0;
use the Apache-2.0 option. Upstream license notices are preserved in the source
archives included under APK `assets/dependency-source`.

Sources: https://github.com/alphacep/vosk-api,
https://github.com/java-native-access/jna,
https://alphacephei.com/vosk/models.

`OfflineSpeech(Context, String)` optionally accepts a JSON phrase array for Vosk
recognition. The original Context-only constructor retains unrestricted speech.
`setGrammar(String)` queues a replacement: only the recognition worker applies it,
with reset/setGrammar between utterances. Include `[unk]` for outside speech.
