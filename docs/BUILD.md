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
