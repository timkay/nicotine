# Secure random bytes

Import `randomBytes(length)` from `random.js`. It returns a Uint8Array filled by
the operating system, or throws; there is no insecure fallback. Counts must be
integers from zero to 16 MiB. Linux chunks getentropy calls at 256 bytes. Apple
uses SecRandomCopyBytes, Windows uses BCryptGenRandom with the system-preferred
provider, and Android calls its installed SecureRandom API through the JavaScript
JNI bridge. No Java code or native runtime changes are included.

The component is shared by Native RDP, console APIs, WebSocket route tokens,
browser-profile IDs, and TLS identity serials/names. Platform selection and calls
remain in the readable bundle. No generated random values are logged or stored
by this component.

Validation: `node tests/test_secure_random.cjs` covers desktop adapter call sizes,
chunk boundaries and native failures. `RUNTIME tests/secure_random.js` exercises
the installed OS generator; run on Linux. Apple, Windows and Android adapters
reuse their established calls but were not executed for this refactor.
