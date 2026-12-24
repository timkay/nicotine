The JavaScript decoder comes from Google's Brotli project and uses the MIT license.
The original file has SHA-256 `7fd3ecb658c9c7e389eaf0aaf7e0adcc8ba47e043c21bdefb8c3caa83d893d35`.
[Upstream decoder](https://github.com/google/brotli/blob/d89c4b1c52e25ddafe047bc78bbee5c1e24b1809/js/decode.js)

Local changes defer initialization, bound the output size, check metadata
padding and stop at the end of the first stream. An over-limit truncated
block can report the output limit before invalid input.

`dictionary-data.js` holds the 122,784 dictionary bytes from Appendix A,
compressed with libdeflate level 12 in zlib format and encoded in Base64.
The decoder expands the data once, on the first static dictionary reference.
It uses the host's inflate function when available and the shared JavaScript
DEFLATE implementation otherwise. [RFC 7932 Appendix A](https://www.rfc-editor.org/rfc/rfc7932.html#appendix-A)

To verify the data without executing the module, Base64-decode the text
between its backticks and decompress the zlib stream. The decoded SHA-256 is
`20e42eb1b511c21806d4d227d07e5dd06877d8ce7b3a817f378f313653f35c70`.
`ModuleTests.test_brotli_dictionary_matches_rfc7932` checks these bytes.
