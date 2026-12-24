# TweetNaCl.js 1.0.3

Source: https://www.npmjs.com/package/tweetnacl/v/1.0.3
Upstream: https://github.com/dchest/tweetnacl-js
Public-domain license is included. The npm tarball integrity was verified.
Original nacl-fast.js SHA-256:
`6bcd37a3b20dce913f82d4b23e4e2b661058b4b953df8a3f8c45d56ac4f72447`.

Changes: expose an ES module instead of the UMD wrapper; remove automatic
browser/Node random-source detection. Mesh supplies OS randomness explicitly.
The cryptographic implementation is otherwise unchanged and readable.
The low-level API also exports the existing Edwards point pack and unpackneg functions for ADB pairing.
