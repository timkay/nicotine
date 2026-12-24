# QuickJS in Nicotine

The engine uses [upstream commit 1cbb32a0b5d2](https://github.com/bellard/quickjs/commit/1cbb32a0b5d235b04cfffb55889958b4ea147fed)
from December 12, 2026. Upstream still labels this snapshot 2026-06-04.
Our VERSION file adds the Git revision for Make, CMake and package receipts.
Keep the upstream source files, including readable `repl.js`, and exclude the
generated REPL bytecode. The Nicotine build omits the standalone shell and
experimental Intl and Temporal libraries. Upstream enables 64-bit NaN boxing
on x86-64 and Apple ARM64. Android ARM64 retains the wider representation.

To compare development runtimes on Linux, run each with
`/usr/bin/time -v PATH_TO_RUNTIME tools/benchmark_quickjs.js` and
`PATH_TO_RUNTIME tools/benchmark_relay_rdp_copy.js`. Alternate versions
and compare medians. Check that the output digests and sums match. The
hash benchmark amplifies the cost of MD4 by repeatedly hashing a large
input. Relay uses it on a short input during NTLM authentication.

## Async context

Nicotine captures the host context when a job is queued or a promise reaction
is registered. Running a callback restores that context for the duration of
the callback. This keeps NodeBox's AsyncLocalStorage values separate across
interleaved tasks, even when another task resolves a pending promise.
Run `python3 -m unittest tests.test_node_compat.CompatibilityTests.test_async_local_storage_propagation`
with NICOTINE_CONSOLE_RUNTIME set to the development runtime.

## Numeric literals

Nicotine sets `ATOD_PRESERVE_FLOAT` when parsing JavaScript numeric literals.
The flag keeps decimal/exponent literals such as `125.0` and `1e3` in QuickJS's
existing float64 representation instead of normalizing integral values to int32.
It does not alter numeric equality, `typeof`, or JSON/string conversion.
No executable source is rewritten or generated.

The host reads the numeric tag during first-call native signature inference.
The installed thunk remains unchanged. Plain integer literals in int32 range
keep their integer representation. Native floating results retain float64 too.

Do not run a formatter that removes `.0` or exponent spelling. These spellings
determine the literal's native type in Nicotine even though ordinary JavaScript
treats them as interchangeable numeric values. See `test_float_literals_forward_through_helpers`
in `tests/test_runtime.py` for executable coverage.

## Windows local time

The Windows-only `getTimezoneOffset()` path compares UTC and local calendar
fields for the same instant, including date/year rollover. This avoids passing
`gmtime()`'s `tm_isdst=0` through `mktime()`, which incorrectly applied standard
time during daylight saving time. The UTC structure is copied before calling
`localtime()`, since the CRT can reuse its buffer.

This is the small fix submitted as
[QuickJS PR #569](https://github.com/bellard/quickjs/pull/569), with the forward
declaration also guarded by `_WIN32`. Other platforms, range/error handling,
the native interop ABI, and runtime capabilities are unchanged. No timezone
database, new API, dependency, or app-specific behavior is added.

Run `python tests/test_windows_date.py` on Windows. It checks controlled
timezones in separate processes, both DST transitions, fractional offsets,
date/year rollover, and agreement with Windows' native conversion of the same
current instant. Set `NICOTINE_RUNTIME` to select a specific runtime executable.

## Linux x86-64 glibc compatibility

QuickJS uses libm's original `fmod@GLIBC_2.2.5` entry point on Linux x86-64
with glibc. A newer build host would otherwise bind `fmod` to `GLIBC_2.38`,
which prevents the executable from loading on Debian 12. The same source is
used in the Make and CMake builds. The symbol is provided by the system libm.

Verify the symbol in the built runtime with `readelf --wide --dyn-syms` and
run `RuntimeTests.test_number_remainder` in `tests/test_runtime.py` using the
development runtime. The symbol binding addresses this `fmod` requirement.
The minimum glibc version of the complete binary depends on its other imports.

## Snapshot validation

Run `PATH_TO_RUNTIME tests/test_quickjs_engine.mjs` with the development
console runtime. For mobile hosts, package the same module with the signed
module test tools. Rebuild the host first so the test exercises the new engine.
The December 12 snapshot passed on Linux, Windows, macOS, a Pixel 9a, an
iOS simulator and a physical iPhone 12 running iOS 26.6. The mobile checks
exercise the engine and native bridge in isolation. They do not test app UIs.
