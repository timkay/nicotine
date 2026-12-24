# Android foreground speech

Shared by Wake Word and Comms. `speech.js` owns microphone consent and polling
of the existing Vosk provider; `audio.js` supplies an optional notification chime.
The consumer supplies `beginUtterance()`, `heard(text, final)`, `send()`, and mutable
`status` and `listening` fields. Consumers own their interpretation and UI.
The app adapter calls `tick()` every 250 ms while active and stops on pause/close.
No recordings, transcript storage, network fallback or runtime changes.
The app manifest must request RECORD_AUDIO. Vosk/model metadata is owned by js/vosk.

`listening` reflects capture availability rather than just a requested session.
The provider sends `capture: active/unavailable`; permission/model loading and
Android-silenced capture remain not listening. `wanted` remains true during a
recoverable interruption, so consumers can still offer Stop. Rebuild consumers'
APKs with the updated provider; do not ship this source alone to an old provider.

`Speech.setPhrases(phrases)` supplies an optional Vosk grammar. It is retained
across speech sessions and forwarded to an active worker between utterances.
Phrase ownership stays with the consuming app; other clients remain unrestricted.
