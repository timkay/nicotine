# iOS speech

Shared by Wake Word and Comms. Uses Apple Speech and AVFoundation with on-device
English recognition required; audio is never sent to a transcription service.
The native audio tap never enters JavaScript. Events are polled on the main
thread; stopping releases audio and cancels pending permission generations.
The component owns its compiled framework declaration and reviewed source.
