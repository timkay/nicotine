# Android notifications

This shared component owns Firebase Messaging dependencies, Java notification
handling, manifest declarations and its JNI adapter. Nothing is added to the
JavaScript runtime. The host APK must include it even when consumers are later
downloaded as source bundles.

Build the Android launcher with `--firebase-config /path/to/google-services.json`.
The APK package must match the Firebase Android registration. Public client
configuration is bundled; a service-account private key must never be included.
Registration requires Google Play services. Android 13 and later asks for notification
permission. FCM does not deliver to an explicitly force-stopped app until reopened.
App registrations and the current device token persist in the host's private
`nicotine-notifications` SharedPreferences. Background handlers stay in Java;
QuickJS callbacks are dispatched only by the Activity on its main thread.

Notifications contain a sender name; the app fetches the message over its normal
authenticated connection. Each app has an independent Android notification channel.
Tap routing accepts only existing bundles in the host's private bundles directory.
