#!/usr/bin/env python3
"""Incrementally build a Nicotine runtime and its source packages."""
import argparse
from functools import partial
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import zipfile

if __package__:
    from .products import app_paths
    from .distribution import remove_older_versions
    from .replace_file import replace_file, reuse_executable
    from .build_paths import atomic_json, output_dir, temporary_output
    from .package_receipt import PackageReceipt, file_sha256
    from .runtime_policy import require_bare_macos_runtime
    from .runtime_version import ensure_recorded
else:
    from products import app_paths
    from distribution import remove_older_versions
    from replace_file import replace_file, reuse_executable
    from build_paths import atomic_json, output_dir, temporary_output
    from package_receipt import PackageReceipt, file_sha256
    from runtime_policy import require_bare_macos_runtime
    from runtime_version import ensure_recorded

ROOT = Path(__file__).resolve().parents[1]


def app_manifests():
    result = {}
    for path in sorted((ROOT / 'apps').glob('*/resource.json')):
        data = json.loads(path.read_text())
        source = path.parent / data.get('source', 'app.js')
        if source.suffix not in ('.js', '.mjs') or not source.is_file():
            continue
        required = ('title', 'identifier', 'executable', 'platforms')
        if any(key not in data for key in required) or not isinstance(data['platforms'], list):
            raise ValueError(f'Invalid app manifest: {path}')
        result[path.parent.name] = data
    return result


def mac_gui(manifest):
    return manifest.get('interface') != 'console' and (
        manifest.get('interface') != 'deferred' or bool(manifest.get('launcher_arguments')))


def command_manifests():
    """Discover standalone commands with the release version their launcher reports."""
    folder = ROOT / 'apps/busybox/applets'
    commands = {path.parent.name: json.loads(path.read_text())
                for path in sorted(folder.glob('*/resource.json'))
                if (path.parent / 'app.js').is_file()}
    if commands:
        collection_version = json.loads((folder.parent / 'resource.json').read_text())['version']
        for metadata in commands.values():
            if not metadata.get('version'):
                metadata['version'] = collection_version
    return commands


def run(command, *, stdout=None):
    print('+', ' '.join(map(str, command)), file=stdout, flush=True)
    subprocess.run([str(item) for item in command], cwd=ROOT, check=True, stdout=stdout)


def target_name(requested):
    if requested != 'auto':
        return requested
    return {'Linux': 'linux', 'Darwin': 'macos', 'Windows': 'windows'}.get(platform.system(), 'linux')


def target_dir(target):
    return output_dir(ROOT, target)


def needs_nokbot_parser(app, manifest):
    return app == 'nokbot' or manifest.get('bundle_apps') or manifest.get('runtime_support') == 'all'


def prepare_nokbot_parser():
    """Generate the portable Bash grammar selected by all Nok Bot desktop builds."""
    destination = ROOT / 'apps/nokbot/tree-sitter'
    generators = {
        destination / 'bash-lexer.cjs': ROOT / 'tools/generate_nokbot_bash_lexer.py',
        destination / 'bash-tables.json': ROOT / 'tools/generate_nokbot_bash_tables.py',
    }
    grammar = ROOT / 'vendor/tree-sitter/bash'
    inputs = [grammar / 'src/parser.c', grammar / 'LICENSE', *generators.values()]
    outputs = [*generators, destination / 'bash-states.jsonl']
    receipt = PackageReceipt(destination, inputs, {}, outputs)
    if not receipt.current():
        destination.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=destination) as temporary:
            staged = Path(temporary)
            for output, generator in generators.items():
                run([sys.executable, generator, staged / output.name])
            for output in outputs:
                (staged / output.name).replace(output)
        receipt.save()
    (destination / 'bash-tables.cjs').unlink(missing_ok=True)


def build_runtime(target, jobs, *, development=False, log=None):
    def run_build(command):
        run(command, stdout=log)
    output = ROOT / ('.cache/development-' + target) if development else target_dir(target)
    output.mkdir(parents=True, exist_ok=True)
    if target == 'linux':
        run_build(['make', f'-j{jobs}', 'DEVELOPMENT=' + ('1' if development else '0'), 'BUILD_DIR=' + str(output)])
        return output / 'nicotine'

    state = ROOT / '.cache/build' / (target + ('-development' if development else ''))
    generator = 'Ninja' if target == 'windows' else None
    cache = state / 'CMakeCache.txt'
    if generator and cache.exists():
        cached_generator = next((line.split('=', 1)[1] for line in cache.read_text().splitlines()
                                 if line.startswith('CMAKE_GENERATOR:INTERNAL=')), None)
        if cached_generator != generator:
            shutil.rmtree(state)
    state.mkdir(parents=True, exist_ok=True)
    command = ['cmake', '-S', '.', '-B', state, '-DCMAKE_BUILD_TYPE=MinSizeRel',
               '-DNICOTINE_DEVELOPMENT=' + ('ON' if development else 'OFF')]
    if target == 'macos':
        ffi_root = os.environ.get('NICO_MACOS_FFI_ROOT')
        if ffi_root:
            command.extend([f'-DFFI_INCLUDE_DIR={ffi_root}/include',
                            f'-DFFI_LIBRARY={ffi_root}/lib/libffi.a'])
        else:
            sdk = subprocess.check_output(
                ['xcrun', '--sdk', 'macosx', '--show-sdk-path'], text=True).strip()
            command.extend([f'-DFFI_INCLUDE_DIR={sdk}/usr/include/ffi',
                            f'-DFFI_LIBRARY={sdk}/usr/lib/libffi.tbd'])
    if generator:
        command.extend(['-G', generator])
    toolchain = os.environ.get('NICO_CMAKE_TOOLCHAIN')
    if not toolchain and target == 'windows':
        local_toolchain = ROOT / '.cache/windows-toolchain.cmake'
        if local_toolchain.exists():
            toolchain = str(local_toolchain)
    if toolchain:
        command.append(f'-DCMAKE_TOOLCHAIN_FILE={toolchain}')
        ffi_root = ROOT / '.cache/mingw-sysroot'
        if target == 'windows' and ffi_root.exists():
            command.extend([f'-DFFI_INCLUDE_DIR={ffi_root}/include',
                            f'-DFFI_LIBRARY={ffi_root}/lib/libffi.a',
                            '-DCMAKE_C_FLAGS=-static-libgcc',
                            '-DCMAKE_EXE_LINKER_FLAGS=-static -static-libgcc'])
    elif target == 'windows':
        # CI's MinGW libffi also has a shared import library. Choose the static
        # archive so downloaded apps do not need libffi/winpthread DLLs.
        compiler = shutil.which('gcc')
        if compiler:
            prefix = Path(compiler).resolve().parents[1]
            archive = prefix / 'lib/libffi.a'
            if archive.exists():
                command.extend([f'-DFFI_INCLUDE_DIR={prefix}/include',
                                f'-DFFI_LIBRARY={archive}',
                                '-DCMAKE_EXE_LINKER_FLAGS=-static -static-libgcc'])
    run_build(command)
    run_build(['cmake', '--build', state, '--parallel', jobs])
    name = 'nicotine.exe' if target == 'windows' else 'nicotine'
    built = state / name
    return copy_build_executable(built, output / name)


def copy_build_executable(source, release, *, contents=None):
    """Keep an unchanged executable in place and replace a changed one atomically."""
    data = source.read_bytes() if contents is None else contents
    if release.is_file() and data == release.read_bytes():
        if release.suffix != '.nic':
            reuse_executable(release)
        return release
    # Keep a running host on its original inode during automatic app reloads.
    descriptor, temporary_name = tempfile.mkstemp(prefix=f'.{release.name}.', dir=release.parent)
    os.close(descriptor)
    temporary_path = Path(temporary_name)
    try:
        temporary_path.write_bytes(data)
        shutil.copystat(source, temporary_path)
        temporary_path.chmod(0o755)
        replace_file(temporary_path, release)
    finally:
        temporary_path.unlink(missing_ok=True)
    return release


def package(runtime, source, output, target=None, scanner=None, *, source_only=False, indexes=None):
    if __package__:
        from .package import pack
    else:
        from package import pack
    output.parent.mkdir(parents=True, exist_ok=True)
    target = target or target_name('auto')
    host = target_name('auto')
    scanner = scanner or (runtime if target == host else target_dir(host) / ('nicotine.exe' if host == 'windows' else 'nicotine'))
    if not scanner.exists():
        scanner = build_runtime(host, os.cpu_count() or 2)
    pack(runtime, ROOT / source, output, target, scanner=scanner, source_only=source_only,
         indexes=None if source_only or target == 'universal' else indexes)


def macos_command_engine(runtime):
    if __package__:
        from .package import unpack_bytes, records
    else:
        from package import unpack_bytes, records
    image = runtime.read_bytes()
    engine, manifest = image, None
    if image.endswith(records.MAGIC):
        # CMake's standard nicotine executable carries Launch. Authenticate it
        # and its native prefix before reusing the original linked Mach-O bytes.
        engine, _, manifest = unpack_bytes(image)
    require_bare_macos_runtime(engine, str(runtime))
    if manifest is not None and (manifest.get('entry') != 'apps/launch/app.js'
            or manifest.get('platform') != 'macos' or not records.verify_bundle(image)):
        raise ValueError('Expected the Mac release runtime or its signed Launch executable')
    return engine


def stage_macos_command(runtime, engine, source, executable, packager):
    # A Mach-O signature covers the executable bytes. The bare host loads
    # NAME.nic beside itself, exactly like the signed CLI installer.
    companion = executable.with_name(executable.name + '.nic')
    packager(runtime, source, companion, 'macos', source_only=True)
    receipt = executable.parent / 'SIGNING.json'
    if receipt.is_file():
        signed = json.loads(receipt.read_text())['inputs']
        for name, digest in ((executable.name, hashlib.sha256(engine).hexdigest()),
                             (companion.name, file_sha256(companion))):
            if name in signed and signed[name] != digest:
                receipt.unlink()
                break
    copy_build_executable(runtime, executable, contents=engine)


def runtime_files(manifests, apps, target, output, indexes=None, *, mac_commands=False):
    """Copy hash-pinned external files from the packaged component graph."""
    if target == 'universal':
        return []  # Its launcher already includes the native deliveries' files.
    try:
        from .package import read_index
    except ImportError:
        from package import read_index
    components = {}
    for app in apps:
        if mac_commands:
            directory = read_index(output / (app + '.nic'), indexes)
        elif target == 'macos' and mac_gui(manifests[app]):
            directory = json.loads((output / manifests[app].get('macos_bundle', app + '.app') / 'Contents/Resources/resource.json').read_text())
        else:
            extension = '.exe' if target == 'windows' else ''
            directory = read_index(output / (app + extension), indexes)
        components.update({app + '/' + name: metadata for name, metadata in directory.get('components', {}).items()})
    names = copy_runtime_files(components, target, output)
    if target == 'windows':
        # Partial rebuilds must leave older apps' declared support files usable.
        required = set(names)
        for app in manifests:
            delivery = output / (app + '.exe')
            if delivery.exists():
                index = read_index(delivery, indexes)
                required.update(index.get('runtime_files', {}).get('windows', []))
        for name in ('WebView2Loader.dll', 'WebView2-LICENSE.txt'):
            if name not in required:
                (output / name).unlink(missing_ok=True)
    return names


def copy_runtime_files(components, target, output):
    """Materialize declared, hash-pinned dependencies for native or MSIX packaging."""
    if __package__:
        from .package import runtime_file_recipes
    else:
        from package import runtime_file_recipes
    recipes = runtime_file_recipes(components)  # Reject conflicts before copying any DLL.
    names = []
    downloads = ROOT / '.cache/runtime-files'
    for asset in recipes.get(target, []):
        name = asset['name']
        if not name or name in ('.', '..') or Path(name).name != name or '/' in name or '\\' in name:
            raise ValueError(f'Invalid runtime file name: {name}')
        checksum = asset['sha256']
        if len(checksum) != 64 or any(c not in '0123456789abcdef' for c in checksum):
            raise ValueError('Runtime download must have a SHA-256 digest')
        downloads.mkdir(parents=True, exist_ok=True)
        archive = downloads / checksum
        if not archive.is_file() or file_sha256(archive) != checksum:
            if not asset['url'].startswith('https://'):
                raise ValueError('Runtime download must use HTTPS')
            with tempfile.TemporaryDirectory(dir=downloads) as staging:
                temporary = Path(staging) / checksum
                with urllib.request.urlopen(asset['url'], timeout=60) as response, temporary.open('wb') as stream:
                    shutil.copyfileobj(response, stream)
                if file_sha256(temporary) != checksum:
                    raise ValueError(f'Runtime download hash mismatch: {name}')
                temporary.replace(archive)
        with zipfile.ZipFile(archive) as bundle, tempfile.TemporaryDirectory(dir=output, prefix='.runtime-') as staging:
            temporary = Path(staging) / name
            with bundle.open(asset['member']) as source, temporary.open('wb') as stream:
                shutil.copyfileobj(source, stream)
            replace_file(temporary, output / name)
        names.append(name)
    return names


def write_checksums(output, names, *, roots=None):
    # Include the complete restored platform bundle, including unchanged apps,
    # vendor runtime files, and PKGs. Ignore temporary files and the list itself.
    candidates = output.rglob('*') if roots is None else (
        path for name in roots for root in [output / name]
        for path in (root.rglob('*') if root.is_dir() else [root]))
    files = {path.relative_to(output) for path in candidates}
    files.update(Path(name.replace('\\', '/')) for name in names)
    files = sorted(path.as_posix() for path in files if not temporary_output(path)
                   and path.name not in ('SHA256SUMS', 'BUILDINFO.json', 'release-part.json')
                   and (output / path).is_file())
    # Keep the checksum list in Unix format even on the MSYS2 Windows runner.
    # GNU sha256sum otherwise treats CRLF's trailing carriage return as part
    # of each filename and reports every entry as missing.
    if (output / 'BUILDINFO.json').is_file():
        files.append('BUILDINFO.json')
    with tempfile.TemporaryDirectory(dir=output, prefix='.checksums-') as directory:
        temporary = Path(directory) / 'SHA256SUMS'
        with temporary.open('w', encoding='utf-8', newline='\n') as stream:
            for name in files:
                stream.write(f'{file_sha256(output / name)}  {name}\n')
        temporary.replace(output / 'SHA256SUMS')



def write_manifest(target, output, runtime, package_names):
    manifest_path = output / 'BUILDINFO.json'
    info = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}
    info.update({'format': 1, 'platform': {'linux': 'Linux', 'macos': 'macOS',
                                           'windows': 'Windows', 'universal': 'Universal'}[target],
                 'architecture': {'linux': 'x86_64', 'windows': 'x86_64', 'macos': 'arm64',
                                  'universal': 'multiple'}[target], 'quickjs': (ROOT / 'vendor/quickjs/VERSION').read_text().strip()})
    # A platform build can move between Linux cross-builds and native Windows.
    # Keep one portable key per artifact instead of retaining stale duplicates.
    names = {name.replace('\\', '/') for name in info.get('artifacts', {})}
    paths = {output / name for name in names if (output / name).is_file()}
    for name in package_names:
        package = output / name
        if package.is_dir():
            paths.update(path for path in package.rglob('*') if path.is_file())
        else:
            paths.add(package)
    if runtime:
        paths.add(runtime)
    info['artifacts'] = {
        path.relative_to(output).as_posix(): {'bytes': path.stat().st_size, 'sha256': file_sha256(path)}
        for path in sorted(paths) if not temporary_output(path.relative_to(output))
    }
    folders = ('src', 'js', 'apps', 'tools')
    if (ROOT / '.git').exists():
        names = subprocess.check_output(['git', 'ls-files', '-z', '--cached', '--others',
                                         '--exclude-standard', '--', *folders], cwd=ROOT)
        names += b''.join(os.fsencode(path) + b'\0' for path in app_paths(ROOT))
        paths = (ROOT / os.fsdecode(name) for name in names.split(b'\0') if name)
    else:
        # Release handoffs carry the selected sources without a Git checkout.
        paths = (path for folder in folders for path in (ROOT / folder).rglob('*')
                 if '__pycache__' not in path.parts and path.suffix != '.pyc')
    info['source_sha256'] = {path.relative_to(ROOT).as_posix(): file_sha256(path)
                             for path in sorted(set(paths)) if path.is_file()}
    info['notes'] = ['.nic contains source/assets for this platform, without a runtime.',
                     'Native app executables (.exe on Windows, extensionless on macOS and Linux) embed the platform runtime bytes listed here.',
                     'Builds must be signed before distribution.']
    if target == 'universal':
        info['notes'] = ['.nic contains source/assets for every supported OS, without a runtime.',
                         'Open these bundles with an installed Nicotine runtime.']
    atomic_json(manifest_path, info)


def main(argv=None, runtime_builder=build_runtime, packager=package):
    real_packager = packager is package
    manifests = app_manifests()
    commands = command_manifests()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--platform', choices=['auto', 'linux', 'macos', 'windows', 'universal', 'all'], default='auto')
    parser.add_argument('--prebuilt', action='store_true',
                        help='package existing runtimes without invoking compilers')
    parser.add_argument('--local', action='store_true',
                        help='replace local build artifacts in place without publishing')
    parser.add_argument('--scanner-runtime', type=Path,
                        help='runtime executable for this host used to scan imports')
    parser.add_argument('--app', action='append', choices=manifests,
                        help='package only this app; repeat for multiple apps (default: all)')
    parser.add_argument('--command', action='append', choices=sorted(commands),
                        help='package a standalone BusyBox command under PLATFORM/commands/ on Linux and Mac or PLATFORM/busybox/ elsewhere')
    parser.add_argument('-j', '--jobs', type=int, default=os.cpu_count() or 2)
    argv = list(argv) if argv is not None else sys.argv[1:]
    args = parser.parse_args(argv)
    if args.app and args.command:
        parser.error('Choose --app or --command, not both')
    target = target_name(args.platform)
    host = target_name('auto')
    if target == 'all':
        if not args.prebuilt:
            parser.error('--platform all requires --prebuilt')
        for system in ('linux', 'macos', 'windows'):
            command = ['--platform', system, '--prebuilt', '--jobs', str(args.jobs)]
            if args.local:
                command += ['--local']
            if args.scanner_runtime:
                command += ['--scanner-runtime', str(args.scanner_runtime)]
            for app in args.app or []:
                command += ['--app', app]
            for name in args.command or []:
                command += ['--command', name]
            main(command, runtime_builder, packager)
        return
    output = target_dir(target)
    mac_commands = target == 'macos' and bool(args.command)
    if target in ('linux', 'macos') and (output / 'busybox').is_dir():
        if (output / 'commands').exists():
            raise ValueError('Both busybox/ and commands/ exist; preserve and reconcile the command outputs first')
        (output / 'busybox').rename(output / 'commands')
    if args.command:
        output /= 'commands' if target in ('linux', 'macos') else 'busybox'
    indexes = {}
    scanner = None
    if args.prebuilt:
        def existing_runtime(system, jobs):
            name = 'nicotine.exe' if system == 'windows' else 'nicotine'
            path = target_dir(system) / name
            if not path.is_file():
                parser.error(f'Missing prebuilt {system} runtime: {path}')
            return path
        runtime_builder = existing_runtime
        scanner = args.scanner_runtime or existing_runtime(host, args.jobs)
        if not scanner.is_file():
            parser.error(f'Missing host scanner runtime: {scanner}')
    elif args.scanner_runtime:
        parser.error('--scanner-runtime requires --prebuilt')
    if real_packager:
        packager = partial(package, scanner=scanner, indexes=indexes)
    if target == 'macos' and not args.local and os.environ.get('NICOTINE_RELEASE') == '1' and not args.command:
        # Only the signing wrapper creates release .app trees, inside its
        # temporary non-indexed stage. Development installations stay separate.
        if (output / '.staging.noindex').exists():
            raise ValueError('Finish the pending Mac submission before rebuilding its inputs')
        apps = [name for name in (args.app or manifests) if 'macos' in manifests[name]['platforms']]
        if not args.prebuilt:
            runtime = runtime_builder(target, args.jobs)
            scanner = runtime if host == target else runtime_builder(host, args.jobs)
        run([sys.executable, 'tools/stage_signed_payloads.py', '--platform', 'macos',
             '--scanner', scanner, '--output', output,
             *[value for name in apps for value in ('--app', name)]])
        print('Mac companions staged; run tools/sign_gui_release.py on Mac to build signed PKGs')
        return
    output.mkdir(parents=True, exist_ok=True)
    source_output = output / ('bundles' if target == 'linux' else 'bundle')
    if target == 'linux' and (output / 'bundle').is_dir():
        (output / 'bundle').rename(source_output)
    source_output.mkdir(parents=True, exist_ok=True)
    for old in output.glob('*.nic'):
        if old.with_suffix('').is_file() or (mac_commands and old.stem in args.command):
            continue  # Signed executable companion, not a public source download.
        old.replace(source_output / old.name)
    if target == 'universal':
        # Remove obsolete Python launchers restored from earlier build caches.
        for old in output.glob('*.run'):
            old.unlink()
        runtime = args.scanner_runtime or target_dir(host) / ('nicotine.exe' if host == 'windows' else 'nicotine')
        if not runtime.exists():
            runtime = runtime_builder(host, args.jobs)
    else:
        runtime = runtime_builder(target, args.jobs)
        # Probe only the native runtime this build can also use as its scanner.
        if real_packager and target == host and (scanner is None or scanner.resolve() == runtime.resolve()):
            ensure_recorded(runtime)
    if args.command:
        manifests = commands
    source_folder = ROOT / ('apps/busybox/applets' if args.command else 'apps')
    requested = args.command or args.app or list(manifests)
    apps = []
    for app in requested:
        if target != 'universal' and target not in manifests[app]['platforms']:
            print(f'Skipping {app}: manifest does not support {target}', flush=True)
            continue
        apps.append(app)
    if real_packager and target in ('linux', 'windows', 'universal') and any(
            needs_nokbot_parser(app, manifests[app]) for app in apps):
        prepare_nokbot_parser()
    # Remove the obsolete second engine even after restoring an older CI cache.
    if target == 'windows':
        (target_dir(target) / 'nicotine-console.exe').unlink(missing_ok=True)
    if mac_commands and apps:
        engine = macos_command_engine(runtime)
    package_names = []
    for app in apps:
        internal_source = target == 'universal' and manifests[app].get('source_download') is False
        if internal_source:
            continue
        extension = '.exe' if target == 'windows' else ''
        name = f"bundle/{app}-v{manifests[app]['version']}.nic" if target == 'universal' else app + extension
        source = source_folder / app / manifests[app].get('source', 'app.js')
        if mac_commands:
            stage_macos_command(runtime, engine, source, output / name, packager)
            package_names.extend((name, name + '.nic'))
        elif target == 'macos' and mac_gui(manifests[app]):
            bundle_name = manifests[app].get('macos_bundle', app + '.app')
            command = [sys.executable, 'tools/build_macos_app.py', app, '--runtime', runtime,
                       '--output', output / bundle_name]
            if args.scanner_runtime:
                command += ['--scanner-runtime', args.scanner_runtime]
            run(command)
            package_names.append(bundle_name)
        else:
            previous_mac_executable = (output / name).read_bytes() if target == 'macos' and (output / name).is_file() else None
            packager(runtime, source, output / name, target)
            if target == 'macos' and previous_mac_executable != (output / name).read_bytes():
                # A new appended executable supersedes its previous signed companion.
                (output / (name + '.nic')).unlink(missing_ok=True)
                (output / 'SIGNING.json').unlink(missing_ok=True)
            package_names.append(name)
        if target in ('linux', 'macos'):
            (output / f'{app}.run').unlink(missing_ok=True)
        if target != 'universal':
            # The source download contains the same platform program as the executable.
            if manifests[app].get('source_download') is not False:
                source_name = (source_output / f"{app}-v{manifests[app]['version']}.nic").relative_to(output).as_posix()
                if mac_commands:
                    copy_build_executable(output / (name + '.nic'), output / source_name)
                else:
                    packager(runtime, source, output / source_name, target, source_only=True)
                package_names.append(source_name)
            # Migrate only known former outputs, leaving unrelated files alone.
            (output / f'{app}-app').unlink(missing_ok=True)
            (output / f'{app}-app.exe').unlink(missing_ok=True)
    # Only retire downloads through this build's version. A partial rebuild
    # can share its output directory with a newer release.
    for app in apps:
        current = source_output / f"{app}-v{manifests[app]['version']}.nic"
        if manifests[app].get('source_download') is False:
            current.unlink(missing_ok=True)
        elif not current.is_file():
            continue
        (source_output / (app + '.nic')).unlink(missing_ok=True)
        remove_older_versions(source_output, app + '-v', manifests[app]['version'], '.nic')
    package_names.extend(runtime_files(manifests, apps, target, output, indexes, mac_commands=mac_commands))
    if target in ('linux', 'windows', 'macos'):
        if __package__:
            from .distribution import archive
            from .package import read_index
        else:
            from distribution import archive
            from package import read_index
        for app in apps:
            if target == 'macos' and not mac_commands and mac_gui(manifests[app]):
                continue
            executable = output / (app + ('.exe' if target == 'windows' else ''))
            index = read_index(output / (app + '.nic') if mac_commands else executable, indexes)
            if __package__:
                from .external_app_assets import app_assets, copy_assets
            else:
                from external_app_assets import app_assets, copy_assets
            external = app_assets(ROOT, app, manifests[app], index, target)
            copy_assets(external, output)
            package_names.extend(name for name, _ in external)
            if not args.local and os.environ.get('NICOTINE_RELEASE') == '1':
                staged_external = [(name, output / name) for name, _ in external]
                support = index.get('runtime_files', {}).get(target, [])
                if mac_commands:
                    support = [app + '.nic', *support]
                version = manifests[app]['version']
                package_names.append(archive(executable, version, target, support, staged_external).name)
            if app == 'nokbot' and not external:
                # Earlier builds placed a reviewed payload next to the executable.
                obsolete = output / 'nok-bot-assets'
                if obsolete.is_dir() and not obsolete.is_symlink():
                    shutil.rmtree(obsolete)
    if not args.command:
        if __package__:
            from .prune_replaced_deliveries import prune
        else:
            from prune_replaced_deliveries import prune
        prune(output, manifests)
    write_manifest(target, output, None if target == 'universal' or args.command else runtime, package_names)
    write_checksums(output, [runtime.name, *package_names, 'libnicotine-qt.so'])
    print(f'Built {target} artifacts in {output}')
    return target, apps


if __name__ == '__main__':
    os.environ['NICOTINE_RELEASE'] = '0'
    main()
