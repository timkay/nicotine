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
runtime release, host, ABI, and toolchain. Use a staged checkout containing
both the framework and application sources.

```sh
python3 tools/check_android_payload.py "$APK" --reference "$TRUSTED_APK" --source "$STAGED_TREE"
```

This check is for single-ABI APKs using the standard Android host. It compares
the DEX and native library byte for byte, rejects bundled Android dependencies
and unrecognized entries, verifies the source bundle signature, and compares
the packaged files and component declarations with the staged checkout.
Additional asset formats require review.

Authenticate the reference and verify the APK signature separately. Inspect
the source, including workers and scripts in HTML. Matching hashes establish
identity. They cannot establish what the code does.


### Android store delivery

Verify the signed developer APK against a trusted runtime before uploading
the corresponding app bundle. Record the package, version code, ABI and
SHA-256 digests of the DEX, native runtime and signed source bundle.

Google Play may add automatic protection after upload. Compare the same
variant from the Play-generated APK sets with and without protection.
Verify the Play signing certificate on every split. Check `classes.dex`
and `assets/app.nic` in the base APK and `libnicotine.so` in the ABI split.
The unprotected runtime and signed source must match the developer build.
Record any additional code in the protected version separately. A difference
in the delivered DEX prevents verifying that file by the original runtime
checksum alone. Investigate differences that cannot be attributed to the
store. Do not change the trusted reference to make a comparison pass.
