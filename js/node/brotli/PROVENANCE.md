The JavaScript decoder comes from Google's Brotli project and uses the MIT license.
The original file has SHA-256 `7fd3ecb658c9c7e389eaf0aaf7e0adcc8ba47e043c21bdefb8c3caa83d893d35`.
[Upstream decoder](https://github.com/google/brotli/blob/d89c4b1c52e25ddafe047bc78bbee5c1e24b1809/js/decode.js)

Local changes defer initialization, bound the output size, check metadata
padding and stop at the end of the first stream. An over-limit truncated
block can report the output limit before invalid input.

The CommonJS factory in `decode.cjs` receives a dictionary reader. NodeBox
compiles it only when the native decoder is unavailable and a script requests
Brotli decoding. The decoder reads the dictionary on its first static word
reference.

`dictionary.zlib` contains the 122,784 bytes from
[RFC 7932 Appendix A](https://www.rfc-editor.org/rfc/rfc7932.html#appendix-A)
compressed with libdeflate level 12 in zlib format. The runtime expands it
with a fixed output limit. The uncompressed SHA-256 is
`20e42eb1b511c21806d4d227d07e5dd06877d8ce7b3a817f378f313653f35c70`.
`ModuleTests.test_brotli_dictionary_matches_rfc7932` checks these bytes.
