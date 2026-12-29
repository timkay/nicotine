# Building Nicotine

## Linux development runtime

Use a C compiler, GNU Make, Git, OpenSSL and libffi development headers, Python 3.12+ with pip, and Node.js 22+ for the JavaScript tests. On Debian and Ubuntu the native packages are `build-essential libssl-dev libffi-dev`.

Run these commands from the repository root.

```sh
python3 -m pip install --target .cache/build/python -r tools/package-requirements.txt deflate==0.8.1
make -j4 test
printf "%s\n" "console.log('Hello from Nicotine')" > .cache/hello.js
.cache/development-linux/nicotine .cache/hello.js
```

Use `make dev` to rebuild just the development runtime. It accepts unsigned code. Use it only for trusted local sources and keep it out of distributions.

## Packaging

Run `python3 tools/build.py --help` for desktop and universal packaging options. Android and iOS use `tools/build_android.py` and `tools/build_ios.py` with their respective platform toolchains. Use `python3 tools/verify_build.py --help` to inspect verification options.

Product builds using `--prebuilt` require a prepared SDK checkout containing the host scanner, release engines for the selected targets and, for Android, the Android runtime cache. The Linux development build above only supplies a local development runtime.

Release builds require a signing key matching the verification key in the runtime. Set `NICOTINE_BUNDLE_SIGNING_KEY` to the path of the authorized private key outside the checkout. No private key is included. Platform signing may require additional credentials.

## Verifying a pure Nicotine package

The standard runtime is the only compiled code permitted in a pure Nicotine
package. Include dependencies as readable JavaScript. Check the final package
after resolving framework components and transitive dependencies.

For Android, compare the APK with a trusted standard build for the same
runtime release, host, ABI, and toolchain. For example, run these commands
on both ARM64 APKs and compare each pair of hashes.

```sh
unzip -Z1 "$APK"
unzip -p "$APK" classes.dex | sha256sum
unzip -p "$APK" lib/arm64-v8a/libnicotine.so | sha256sum
unzip -p "$APK" assets/android-artifacts.json
```

Confirm that the artifact list is empty and inspect the inventory for extra
DEX files, native libraries, archives, and executable assets. Extract
`assets/app.nic` with `tools/package.py`’s `unpack_bytes` and compare its files
and component declarations with the staged sources using
`verify_checkout_sources`. Inspect the JavaScript, including scripts in HTML
and workers. Matching runtime hashes establish binary identity only. The
reference build must be authenticated separately.
