#!/usr/bin/env python3
"""Require every manifest-supported app, then verify its bundle and engine kind."""
import argparse
import json
import hashlib
import plistlib
from pathlib import Path

import build
import macos_bundle
from runtime_policy import require_release_runtime
from package import unpack_bytes, verify_checkout_sources
from bundle_signing import verify_bundle


def applications(platform):
    return {name: manifest for name, manifest in build.app_manifests().items()
            if manifest['platforms'] and (platform == 'universal' or platform in manifest['platforms'])}


def verify_mac_resources(resources, signed, embedded):
    index = json.loads((resources / 'resource.json').read_bytes())
    if index.get('entry') != signed['entry'] or index.get('components') != signed['components']:
        raise ValueError(f'{resources}: resource index differs from signed companion')
    # Locally assembled wrappers extract the inputs before the packager adds
    # the bootstrap and generated directory. Pre-signed wrappers include both.
    files = index['files']
    generated = {'@nicotine/bundle.json', '@nicotine/bootstrap.js'}
    if files.keys() - generated != signed['files'].keys() - generated:
        raise ValueError(f'{resources}: resource file list differs from signed companion')
    for name, item in files.items():
        authenticated = signed['files'].get(name)
        if not authenticated or item['sha256'] != authenticated['sha256']:
            raise ValueError(f'{resources}: source hash differs from signed companion: {name}')
        if not embedded and hashlib.sha256((resources / name).read_bytes()).hexdigest() != authenticated['sha256']:
            raise ValueError(f'{resources}: invalid source hash: {name}')
    if not embedded:
        for name, metadata in signed['components'].items():
            if json.loads((resources / name).read_bytes()) != metadata:
                raise ValueError(f'{resources}: extracted component metadata differs: {name}')


def verify(platform, output, names=None, sources=False, msix=False):
    manifests = applications(platform)
    if names:
        unknown = set(names) - manifests.keys()
        if unknown: raise ValueError('Apps unsupported on ' + platform + ': ' + ', '.join(sorted(unknown)))
        manifests = {name: manifests[name] for name in names}
    if msix:
        if platform != 'windows':
            raise ValueError('--msix requires Windows')
        from windows_release import windows_release
        for name, manifest in manifests.items():
            if windows_release(output, name, manifest, sources_root=build.ROOT if sources else None) is None:
                raise ValueError('Collected signed MSIX receipt is missing: ' + name)
        print(f'Verified {len(manifests)} signed Windows MSIX deliveries')
        return
    runtime = None if platform == 'universal' else (output / ('nicotine.exe' if platform == 'windows' else 'nicotine')).read_bytes()
    if runtime:
        require_release_runtime(runtime, str(output))
    def same_engine(path):
        if path.read_bytes() == runtime:
            return True
        if platform == 'macos' and path.with_name(path.name + '.nic').is_file():
            from sign_macos import engine_bytes
            return engine_bytes(path) == engine_bytes(output / 'nicotine')
        return False
    count = 0
    for name, manifest in manifests.items():
        paths = []
        app_companion = None
        if platform == 'macos' and build.mac_gui(manifest):
            bundle = output / manifest.get('macos_bundle', name + '.app') / 'Contents'
            info = plistlib.loads((bundle / 'Info.plist').read_bytes())
            title = macos_bundle.engine_name(info)
            launcher = macos_bundle.launcher_name(title, manifest.get('launcher_arguments'))
            if (title != manifest['title'] or info.get('CFBundleExecutable') != launcher
                    or not (bundle / 'MacOS' / launcher).is_file()):
                raise ValueError(f'{bundle}: unexpected app executable')
            if not same_engine(bundle / 'MacOS' / title):
                raise ValueError(f'{bundle}: embedded runtime differs')
            resources = bundle / 'Resources'
            app_companion = resources / (title + '.nic')
            link = bundle / 'MacOS' / app_companion.name
            if not link.is_symlink() or link.readlink() != Path('../Resources') / app_companion.name:
                raise ValueError(f'{bundle}: runtime companion differs from {app_companion}')
            paths.append((app_companion, True))
        elif platform != 'universal':
            suffix = '.exe' if platform == 'windows' else ''
            executable = output / (name + suffix)
            companion = executable.with_name(executable.name + '.nic')
            if platform == 'macos' and companion.is_file():
                if not same_engine(executable):
                    raise ValueError(f'{executable}: native engine differs')
                paths.append((companion, True))
            else:
                paths.append((executable, False))
        if manifest.get('source_download') is not False:
            paths.append((output / ('bundles' if platform == 'linux' else 'bundle') / f"{name}-v{manifest['version']}.nic", True))
        for path, source_only in paths:
            data = path.read_bytes()
            if not verify_bundle(data):
                raise ValueError(f'{path}: missing or invalid release signature')
            binary, payload, index = unpack_bytes(data)
            universal_mac_app = path == app_companion and index['platform'] == 'universal' and 'macos' in index.get('platforms', [])
            if index['platform'] != platform and not universal_mac_app:
                raise ValueError(f'{path}: wrong platform')
            if (index.get('kind') == 'source') != source_only:
                raise ValueError(f'{path}: wrong runtime/source delivery kind')
            if not source_only and binary != runtime:
                raise ValueError(f'{path}: embedded runtime differs from the platform build')
            expected_entry = f"apps/{name}/{manifest.get('source', 'app.js')}"
            if index.get('entry') != expected_entry:
                raise ValueError(f"{path}: expected entry {expected_entry}, found {index.get('entry')}")
            metadata = index['components']['apps/' + name + '/resource.json']
            if metadata != manifest:
                raise ValueError(f'{path}: bundled app metadata is stale')
            if platform == 'universal' and index.get('platforms') != manifest['platforms']:
                raise ValueError(f'{path}: universal bundle omits a declared platform')
            if path == app_companion:
                verify_mac_resources(resources, index, manifest.get('embedded_assets'))
            if sources:
                verify_checkout_sources(build.ROOT, payload, index, path)
            count += 1
    if platform == 'universal':
        # A restored cache must not accidentally publish obsolete native engines.
        extra = [path for path in output.rglob('*') if path.is_file() and
                 path.name not in {'BUILDINFO.json', 'SHA256SUMS', '.ci-cache.json', 'release-part.json'} and path.suffix != '.nic']
        if extra:
            raise ValueError('Universal delivery contains non-bundle files: ' + ', '.join(map(str, extra)))
    print(f'Verified {count} deliveries for {len(manifests)} {platform} apps')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('platform', choices=['linux', 'macos', 'windows', 'universal', 'android', 'ios'])
    parser.add_argument('--app', action='append', help='Verify only this app (repeatable)')
    parser.add_argument('--sources', action='store_true', help='Compare every included source/asset with the checkout')
    parser.add_argument('--msix', action='store_true', help='Verify collected Windows MSIX releases instead of portable executables')
    parser.add_argument('--list', action='store_true', help='List supported apps without requiring a build')
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    if args.list:
        print(' '.join(applications(args.platform)))
        return
    if args.platform in ('android', 'ios'):
        parser.error('Mobile builders verify their APK/app outputs; use --list for manifest discovery')
    verify(args.platform, args.output or build.target_dir(args.platform), args.app, args.sources, args.msix)


if __name__ == '__main__':
    main()
