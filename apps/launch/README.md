# Launch

Launch starts one supplied app, passing its arguments unchanged. It also handles
help, engine version, licenses, and module inspection. It is a console app on
Linux, macOS, and Windows, discovered and packaged like other applications.

`app.js` calls the shared `command-line` component maintained in
`js/command-line/`. The Nicotine installer imports that same maintained source
through ordinary relative paths. Shared files occur once in the source and
bundle trees; there is no dependency-copying step or import alias.

The standard engine build bundles this app as its default entry. At that first
build there is no executable module scanner, so `tools/build_launch.py` uses
this manifest's entry, declared dependencies, and assets with the normal bundle encoder.
The resulting engine then scans imports for ordinary packaging, including this
app's own `launch` and runtime-free `launch.nic` packages.

No GUI is opened; Launch is omitted from the graphical Launcher picker.
`installer` additionally provides `--install` and `--installer`. `launcher`
is the separate app picker.

Validation: `python3 tests/test_launch.py` checks the initial build without an
executable scanner, normal bundle equivalence, and argument delivery through
source files, `.nic`, and `.run` packages.
