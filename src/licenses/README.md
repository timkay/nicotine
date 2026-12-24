# Runtime third-party notices

Every newly built standard runtime contains these texts, plus
`vendor/quickjs/LICENSE` and `vendor/tinf/LICENSE`, as named compressed runtime
assets. `tools/embed_licenses.py` emits self-describing byte records alongside the
bootstrap header. Compiler guards select Windows, GCC, and glibc notices. Make and
CMake track all inputs. Builds do not download notices.

Read them through `File.runtime('licenses/QUICKJS.txt').text()`; available names are
in `nicotine.runtimeFiles`. Inspector shows them under `@runtime/licenses/`. They
belong to the engine, independent of the app bundle and present in bare engines,
native `.run` files, and engines carried in universal `.run` files.

For offline listing/extraction without executing the binary:

```sh
python3 tools/package.py runtime-assets build/linux
python3 tools/package.py runtime-assets build/linux /tmp/nicotine-notices
```

The dedicated `--nicotine-licenses` C option has been removed. A future JavaScript
launch app can provide license presentation as ordinary application behavior.

Each `NICAS01\n` record contains little-endian name/stored/expanded lengths,
SHA-256 of the original bytes, UTF-8 filename, and zlib-compressed content. The
record header is 52 bytes. Offline readers bound decompression and verify hashes.
The records are data, never executable JavaScript. Rebuild engines to acquire them.
An app's own distribution notices remain that app's responsibility.

## Provenance and scope

Reviewed September 24, 2026. These licenses apply to their respective
third-party components. This collection does not select a license for
Nicotine's own source or grant rights to applications.

- **QuickJS:** the vendored `LICENSE` is retained verbatim. The supplementary
  copyright list preserves credits from the vendored C/header file notices,
  including the 2024 dtoa and 2025 engine copyrights absent from the older
  top-level license header. These sources use the same MIT permission text.
- **libffi:** `LIBFFI.txt` retains the local libffi 3.4.7 `LICENSE`, additional
  common/x86/AArch64 source copyrights, and the public-domain statement for
  its dlmalloc 2.8.3 implementation. Static Windows and macOS builds distribute
  library code; Linux currently uses the system shared library. Recheck
  credits when CI updates its independently installed libffi version.
  Upstream: <https://github.com/libffi/libffi>.
- **Unicode:** `UNICODE.txt` is the verbatim Unicode License V3 downloaded from
  <https://www.unicode.org/license.txt>. The vendored QuickJS table is generated
  from Unicode data. Its precise input data revision is not recorded in this
  vendored subset, so that provenance still needs confirmation; retaining
  today's notice does not establish the historical input version.
- **MinGW-w64:** `MINGW-W64.txt` is the upstream `COPYING` file from
  <https://github.com/mingw-w64/mingw-w64/blob/master/COPYING>.
  `MINGW-CRT.txt` retains the Lucent, David Gay, Sun, and Keith Marshall CRT
  notice blocks from the locally installed toolchain's Debian copyright
  inventory. Preserve public-domain attributions in source too. The inventory
  covers runtime families; it is not an object-by-object linker map.
- **winpthreads:** `WINPTHREADS.txt` is the complete upstream MIT/BSD notice:
  <https://github.com/mingw-w64/mingw-w64/blob/master/mingw-w64-libraries/winpthreads/COPYING>.
  winpthreads symbols were present in the inspected Windows engine.
- **GCC:** `GCC-EXCEPTION.txt` is the complete upstream `COPYING.RUNTIME` from
  <https://github.com/gcc-mirror/gcc/blob/master/COPYING.RUNTIME>.
  `GPL-3.txt` is the verbatim `/usr/share/common-licenses/GPL-3` text. They are
  included together for GCC builds, explicitly identifying the runtime
  exception. This is not a declaration that Nicotine is GPL-licensed.
- **glibc:** `GLIBC.txt` identifies the dynamically linked system libraries;
  `LGPL-2.1.txt` is the verbatim `/usr/share/common-licenses/LGPL-2.1` text.
  Nicotine does not redistribute these system libraries. Distribution-specific
  source and additional notices remain available from the OS distributor.
- **tinf:** the small zlib/Deflate decoder is pinned in `vendor/tinf/`; its full
  zlib-license notice is included as `licenses/TINF.txt`. The only local source
  modification rejects trailing bytes after a complete Deflate stream.
- **Not included:** uzlib (not used), Python itself (not bundled by the
  universal launcher), desktop toolkits, and WebView2. The latter's loader has
  its own existing app support-file notice. OS frameworks are not copied into
  the core runtime.

Dependency upgrades, new architectures, changed compiler support, or newly
bundled libraries require revisiting this inventory. The macOS executable was
not available for binary inspection in this review. No app license or EULA
was audited by this change.

## Isolated verification

```sh
python3 -B tests/test_licenses.py
```

The test generates headers and compiles small notice-printing fixtures only
inside a temporary directory. It does not build a Nicotine runtime, assemble
apps, overwrite `build/`, or start GUI programs. Platform-selection fixtures
are host-compiled checks, not execution on Windows or macOS.
