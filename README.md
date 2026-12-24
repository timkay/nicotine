# Nicotine

Nicotine is a lightweight JavaScript runtime and application framework for Linux, macOS, Windows, Android and iOS. It runs JavaScript with QuickJS and gives apps access to native platform APIs.

[Build the runtime on Linux](docs/BUILD.md) and run a script, then explore the [clock example](apps/clock), [JavaScript modules](js) and [native runtime](src).

## Applications

[Relay](https://github.com/timkay/relay) and [Authenticator Keyboard](https://github.com/timkay/authenticator-keyboard) each pin a Nicotine revision in `nicotine.lock`. You can run their tests from their own repositories.

To check out both apps inside this framework checkout, run `python3 tools/products.py`. It initializes the pinned submodules and links their app directories under `apps/`.

## License

Copyright (c) 2026 Tim Kay. Nicotine is available under the [MIT License](LICENSE).

Third-party components retain their own licenses. See [runtime notices](src/licenses), [vendored sources](vendor) and the notices in individual [JavaScript modules](js). Run `nicotine --licenses` for the notices embedded in your runtime.
