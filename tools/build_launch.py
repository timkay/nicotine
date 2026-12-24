#!/usr/bin/env python3
"""Attach the normal Launch app bundle to a newly linked engine.

The initial engine has no app and cannot scan modules yet. Launch therefore owns
an explicit file inventory: its entry, shared dependencies, and assets.
After this build, Launch's module-inspection command scans every other app.
"""
import argparse
import json
from pathlib import Path

if __package__:
    from .package import asset_files, encode_files, write_bundle
else:
    from package import asset_files, encode_files, write_bundle

ROOT = Path(__file__).resolve().parents[1]


def module_input(root, name):
    shared = (root / 'js').resolve()
    path = (shared / name).resolve()
    if not path.is_relative_to(shared) or path.suffix != '.js' or not path.is_file():
        raise ValueError(f'Invalid Launch module: {name}')
    return path, path.parent / 'resource.json'


def build(engine, output, platform, *, development=False):
    app = ROOT / 'apps/launch'
    root = ROOT
    manifest = json.loads((app / 'resource.json').read_text())
    source = app / manifest.get('source', 'app.js')
    modules = {source}
    components = {app / 'resource.json'}
    for name in manifest['dependencies']:
        module, metadata = module_input(ROOT, name)
        modules.add(module)
        if metadata.is_file():
            components.add(metadata)
    paths = [source, *sorted(modules - {source})]
    paths.extend(asset_files(app, manifest))
    payload, files = encode_files(paths, root, modules)
    if manifest.get('description'):
        files[source.relative_to(root).as_posix()]['description'] = manifest['description']
    directory = dict(entry=source.relative_to(root).as_posix(), files=files, interface=manifest['interface'],
                     components={path.relative_to(root).as_posix(): json.loads(path.read_text())
                                 for path in sorted(components)})
    output = Path(output)
    write_bundle(Path(engine).read_bytes(), payload, directory, output, platform, development=development)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('engine')
    parser.add_argument('output')
    parser.add_argument('--platform', required=True, choices=['linux', 'macos', 'windows'])
    parser.add_argument('--development', action='store_true', help='Attach unsigned Launch only to a development engine')
    args = parser.parse_args()
    build(args.engine, args.output, args.platform, development=args.development)
