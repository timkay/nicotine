# Tree-sitter and Bash grammar

These are the unmodified Tree-sitter C runtime and generated Bash grammar used
by the NodeBox Bash parser adapter. They are MIT licensed; see each directory's
`LICENSE` file. The runtime source comes from npm `tree-sitter@0.21.1` and the
grammar from `tree-sitter-bash@0.21.0`, matching the original daemon's versions.

The Bash differential suite also uses the unmodified `test/corpus/` fixtures from
the upstream [v0.21.0 source release](https://github.com/tree-sitter/tree-sitter-bash/releases/tag/v0.21.0).
They share the grammar's MIT license. Its generated parser matches the vendored
file byte for byte. Run the whole-tree comparison with
`JS_TEST_ENGINE=build/linux/nodebox.run python3 -m unittest discover -s tests -p test_nokbot_bash_tree.py`.

The original npm archives' SHA-512 integrities are:

- `tree-sitter@0.21.1`: `7dxoA6kYvtgWw80265MyqJlkRl4yawIjO7S5MigytjELkX43fV2WsAXzsNfO7sBpPPCF5Gp0+XzHk0DwLCq3xQ==`
- `tree-sitter-bash@0.21.0`: `UuXf+wliu1mmS/O2Iz7OQghExM4a+lk+GaVPndZVpAJnFuzanaN33UcHOsrmngHxaOXHz5JSZrwp6i2qM/PKag==`

Build a host library for validation with:

```sh
cmake -S vendor/tree-sitter -B build/tree-sitter -DCMAKE_BUILD_TYPE=Release
cmake --build build/tree-sitter --config Release
```

Native builds for each OS and architecture must supply their own library; the
library built for one platform cannot be placed in another platform's release.

For independent inputs run `python3 tools/collect_nokbot_bash_corpus.py`.
It writes GNU Bash 5.2 test scripts and Bash-applicable mvdan/sh v3.12.0
fixtures to `build/bash-external/cases.json`, with their upstream identifiers.
The collector verifies both archive digests. It reads the fixtures as data
and omits byte sequences that cannot be represented as UTF-8 text. Feed these
inputs to both parsers and compare the trees returned by the pinned grammar.
