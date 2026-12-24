#!/usr/bin/env python3
"""Build a readable, self-contained macOS app bundle for one JavaScript app."""
from contextlib import contextmanager
import argparse
import hashlib
import json
from pathlib import Path
import plistlib
import sys
import shutil
import shlex
import struct
import subprocess
import tempfile

try:
    from .build import app_manifests, mac_gui, needs_nokbot_parser, prepare_nokbot_parser
    from .package import app_metadata, bundle_sources, unpack_bytes, write_bundle, UNIVERSAL_HEADER
    from . import macos_bundle, records
    from .bundle_signing import verify_bundle
    from .package_receipt import PackageReceipt
    from .runtime_policy import require_release_runtime, require_development_runtime, native_engine
    from .external_app_assets import app_assets, copy_assets
except ImportError:
    from build import app_manifests, mac_gui, needs_nokbot_parser, prepare_nokbot_parser
    from package import app_metadata, bundle_sources, unpack_bytes, write_bundle, UNIVERSAL_HEADER
    import macos_bundle
    import records
    from bundle_signing import verify_bundle
    from package_receipt import PackageReceipt
    from runtime_policy import require_release_runtime, require_development_runtime, native_engine
    from external_app_assets import app_assets, copy_assets


ROOT = Path(__file__).resolve().parents[1]


def bundle_version(version):
    """Encode the app revision using Apple's 4-digit/2-digit/2-digit limits."""
    revision = int(version.rsplit('.', 1)[-1])
    major = revision // 10000 + 1
    if revision < 0 or major > 9999:
        raise ValueError('App revision exceeds the macOS bundle version range')
    return f'{major}.{revision // 100 % 100}.{revision % 100}'


def development_companion(runtime, payload, directory):
    """Reuse native engine bytes; place the unsigned development app beside them."""
    require_development_runtime(runtime)
    engine = native_engine(runtime)
    manifest = dict(directory, format=5, abi='0.1', platform='macos', kind='source',
                    development=True, runtime_sha256=hashlib.sha256(engine).hexdigest())
    companion = records.encode(b'#!/usr/bin/env nicotine\n', payload, manifest,
        lambda data, item: data[item['offset']:item['offset'] + item['length']], unsigned=True)
    return engine, companion


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('app', nargs='?')
    parser.add_argument('--list', dest='list_platform', metavar='PLATFORM')
    parser.add_argument('--runtime', type=Path)
    parser.add_argument('--scanner-runtime', type=Path,
                        help='host-native runtime for scanning imports; never executed from the Mac payload')
    parser.add_argument('--output', type=Path)
    parser.add_argument('--companion', type=Path, help='Verified pre-signed source bundle; never re-encoded')
    parser.add_argument('--development', action='store_true',
                        help='reuse the development engine with a local unsigned or supplied signed companion')
    parser.add_argument('--sign', metavar='IDENTITY',
                        help='sign the app bundle with this codesign identity')
    args = parser.parse_args()

    manifests = app_manifests()
    if args.list_platform:
        for name, manifest in manifests.items():
            if args.list_platform in manifest['platforms'] and mac_gui(manifest):
                print(name)
        return
    if not args.app or args.app not in manifests:
        parser.error('choose an app manifest or use --list')
    if not args.runtime or not args.output:
        parser.error('--runtime and --output are required when building an app')
    if args.output.suffix.lower() != '.app' or args.output.is_symlink():
        parser.error('--output must name an .app bundle, not a parent directory or symlink')
    if args.output.exists() and not args.output.is_dir():
        parser.error('--output already exists as a file; choose an .app directory')
    if args.output.resolve().suffix.lower() != '.app':
        parser.error('--output must resolve to an .app bundle')
    manifest = manifests[args.app]
    if not mac_gui(manifest):
        parser.error('Console applications use extensionless executables in ZIP archives; they do not have a GUI .app wrapper')
    if 'macos' not in manifest['platforms']:
        parser.error(f'{args.app} is not supported on macos')

    source = ROOT / 'apps' / args.app / manifest.get('source', 'app.js')
    runtime = args.runtime.resolve()
    host_scanner = ROOT / ('build/windows/nicotine.exe' if sys.platform == 'win32' else 'build/linux/nicotine')
    scanner = args.scanner_runtime or (runtime if sys.platform == 'darwin' else host_scanner)
    if not runtime.is_file():
        parser.error(f'Missing macOS runtime: {runtime}')
    if not args.companion and not scanner.is_file():
        parser.error(f'Missing host scanner runtime: {scanner}; use --scanner-runtime')
    if args.sign and sys.platform != 'darwin':
        parser.error('--sign requires macOS')
    if args.development and args.sign:
        parser.error('--development cannot be combined with --sign')
    runtime_bytes = runtime.read_bytes()
    if args.development:
        require_development_runtime(runtime_bytes)
    else:
        require_release_runtime(runtime_bytes, str(runtime))
    signed = args.companion.read_bytes() if args.companion else None
    if signed is not None:
        if not verify_bundle(signed):
            raise ValueError('Invalid companion signature')
        _, payload, directory = unpack_bytes(signed)
        component = app_metadata(directory, args.app)
        platform_matches = (directory['platform'] == 'macos'
                            or (directory['platform'] == 'universal'
                                and 'macos' in directory.get('platforms', [])))
        if (not platform_matches or directory.get('kind') != 'source'
                or component != manifest):
            raise ValueError('Companion metadata differs from the selected Mac app')
        if not args.development and runtime_bytes.endswith(records.MAGIC):
            raise ValueError('Pre-signed companions require a bare release engine')
    else:
        if needs_nokbot_parser(args.app, manifest):
            prepare_nokbot_parser()
        payload, directory = bundle_sources(source, scanner, 'macos')
    external = app_assets(ROOT, args.app, manifest, directory, 'macos')
    bundle = args.output.resolve()
    inputs = [Path(__file__), Path(macos_bundle.__file__), ROOT / 'tools/package.py', ROOT / 'tools/package_receipt.py',
              *(folder for _, folder in external)]
    if signed is None:
        inputs.extend([ROOT / 'js/bootstrap.js', ROOT / 'tools/records.py'])
    receipt = PackageReceipt(bundle, inputs,
        {'runtime_sha256': hashlib.sha256(runtime_bytes).hexdigest(),
         'payload': hashlib.sha256(payload).hexdigest(), 'directory': directory,
         'companion_sha256': hashlib.sha256(signed).hexdigest() if signed is not None else None,
         'manifest': manifest, 'sign': args.sign, 'development': args.development}, [bundle])
    if receipt.current():
        print(f'Unchanged: {bundle}')
        return
    arguments = manifest.get('launcher_arguments', [])
    if not isinstance(arguments, list) or any(not isinstance(value, str) for value in arguments):
        parser.error('launcher_arguments must be a list of strings')
    with staged_app(bundle) as candidate:
        assemble(candidate, args, arguments, manifest, runtime_bytes, payload, directory, external, signed)
    (bundle.parent / 'SIGNING.json').unlink(missing_ok=True)
    receipt.save()
    print(bundle)


@contextmanager
def staged_app(destination):
    """Finish and verify the candidate before replacing a working app."""
    destination.parent.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(dir=destination.parent, prefix='.app-build-'))
    candidate = staging / destination.name
    previous = staging / 'previous'
    try:
        yield candidate
        if destination.exists():
            destination.rename(previous)
        try:
            candidate.rename(destination)
        except OSError:
            if previous.exists():
                previous.rename(destination)
            raise
        if previous.exists():
            shutil.rmtree(previous)
    finally:
        # If rollback itself fails, leave the previous app available for recovery.
        if not previous.exists():
            shutil.rmtree(staging)


def assemble(bundle, args, arguments, manifest, runtime_bytes, payload, directory, external, signed):
    # Most apps start the engine directly. Only a launcher that supplies actual
    # default arguments (the installer) needs a shell wrapper.
    title = macos_bundle.engine_name({'CFBundleName': manifest['title']})
    executable = bundle / 'Contents/MacOS' / macos_bundle.launcher_name(title, arguments)
    resources = bundle / 'Contents/Resources'
    companion = resources / (title + '.nic')
    executable.parent.mkdir(parents=True, exist_ok=True)
    resources.mkdir(parents=True, exist_ok=True)
    copy_assets(external, resources)
    directory['source_sha256'] = hashlib.sha256(payload).hexdigest()
    info = {
        **manifest.get('plist', {}),
        'CFBundleIdentifier': manifest['identifier'],
        'CFBundleName': manifest['title'],
        'CFBundleDisplayName': manifest['title'],
        'CFBundleExecutable': executable.name,
        'CFBundlePackageType': 'APPL',
        'CFBundleVersion': bundle_version(manifest.get('version', '0.1.0')),
        'CFBundleShortVersionString': manifest.get('version', '0.1.0'),
        'NSHighResolutionCapable': True,
        **({'LSMinimumSystemVersion': manifest['macos_minimum']} if 'macos_minimum' in manifest else {}),
    }
    files = {}
    if arguments:
        launcher = f'''#!/bin/sh
app_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
if [ "$#" -eq 0 ]; then set -- {shlex.join(arguments)}; fi
exec "$app_dir/MacOS/"{shlex.quote(title)} "$@"
'''
        files[executable] = launcher.encode()
    # An embedded upstream payload already ships inside the authenticated companion.
    if not args.development and not manifest.get('embedded_assets'):
        for name, component in directory.get('components', {}).items():
            files[resources / name] = (json.dumps(component, indent=2) + '\n').encode()
        for name, item in directory['files'].items():
            files[resources / name] = payload[item['offset']:item['offset'] + item['length']]
    icon_entry = directory['files'][directory['icon']]
    icon = payload[icon_entry['offset']:icon_entry['offset'] + icon_entry['length']]
    if icon[:8] != b'\x89PNG\r\n\x1a\n' or struct.unpack('>II', icon[16:24]) != (256, 256):
        raise ValueError('App icons must be 256 by 256 PNG files')
    files[resources / 'Nicotine.icns'] = b'icns' + struct.pack('>I', len(icon) + 16) + b'ic08' + struct.pack('>I', len(icon) + 8) + icon
    info['CFBundleIconFile'] = 'Nicotine.icns'
    files[bundle / 'Contents/Info.plist'] = plistlib.dumps(info)
    if not args.development:
        try:
            from .runtime_version import recorded_version
        except ImportError:
            from runtime_version import recorded_version
        version = recorded_version(runtime_bytes)
        if version:
            directory['runtime_version'] = version
    files[resources / 'resource.json'] = (json.dumps(directory, indent=2) + '\n').encode()
    bundled_runtime = executable.parent / title
    if args.development and not args.companion:
        engine, source_bytes = development_companion(runtime_bytes, payload, directory)
        bundled_runtime.write_bytes(engine)
        files[companion] = source_bytes
    else:
        bundled_runtime.write_bytes(native_engine(runtime_bytes))
    bundled_runtime.chmod(0o755)
    for path, data in files.items():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    executable.chmod(0o755)
    if signed is not None:
        companion.write_bytes(signed)
    elif not args.development:
        source_directory = {key: value for key, value in directory.items() if key != 'source_sha256'}
        write_bundle(UNIVERSAL_HEADER, payload, source_directory, companion,
                     'macos', source_only=True)
    (bundled_runtime.parent / companion.name).symlink_to('../Resources/' + companion.name)
    if args.sign:
        from sign_macos import sign
        with tempfile.TemporaryDirectory() as temporary:
            entitlements = Path(temporary) / 'entitlements.plist'
            entitlements.write_bytes(plistlib.dumps({'com.apple.security.cs.disable-library-validation': True}))
            if executable != bundled_runtime:
                sign(bundled_runtime, args.sign, entitlements)
            sign(bundle, args.sign, entitlements)
        subprocess.run(['codesign', '--verify', '--deep', '--strict', str(bundle)], check=True)


if __name__ == '__main__':
    main()
