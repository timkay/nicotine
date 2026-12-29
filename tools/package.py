#!/usr/bin/env python3
"""Pack readable ES modules; inspect/extract without executing an application."""
import argparse
import hashlib
import fnmatch
from contextlib import contextmanager
from functools import cache, partial
import json
import mimetypes
import os
import re
from pathlib import Path, PurePosixPath
import shutil
import struct
import subprocess
import sys
import tempfile
import zlib

try:
    from .replace_file import replace_file, reuse_executable
    from .external_app_assets import verify_assets
    from .package_receipt import file_sha256
    from . import records
    from .runtime_policy import DEVELOPMENT_MARKER, require_release_runtime, require_development_runtime
    from .dynamic_imports import dynamic_imports
    from .platform_modules import platform_imports
    from .java_dependencies import discover_sources
except ImportError:
    from replace_file import replace_file, reuse_executable
    from external_app_assets import verify_assets
    from package_receipt import file_sha256
    import records
    from runtime_policy import DEVELOPMENT_MARKER, require_release_runtime, require_development_runtime
    from dynamic_imports import dynamic_imports
    from platform_modules import platform_imports
    from java_dependencies import discover_sources

FOOTER = struct.Struct('<QQQ8s')
LEGACY_FOOTER = struct.Struct('<QQ8s')
MAGIC = b'NICOPK04'
UNIVERSAL_HEADER = b'#!/usr/bin/env nicotine\n'
LIMIT = 16 * 1024 * 1024
PLATFORM = {'darwin': 'macos', 'win32': 'windows'}.get(sys.platform, 'linux')
_scanners = {}


def app_metadata(index, name):
    """Read the packaged app declaration and verify its selected entry point."""
    directory = f'apps/{name}/'
    metadata = index['components'].get(directory + 'resource.json')
    if not metadata or index.get('entry') != directory + metadata.get('source', 'app.js'):
        raise ValueError(f'Companion metadata differs from the selected app: {name}')
    return metadata


def prepare_scanner(runtime):
    """Attach Launch when given a bare host runtime; never modify that runtime."""
    runtime = Path(runtime).resolve()
    binary = runtime.read_bytes()
    if binary.endswith((MAGIC, records.MAGIC)):
        return runtime
    key = digest(binary)
    scanner = _scanners.get(key)
    if scanner is not None and scanner.is_file():
        return scanner
    if __package__:
        from .build_launch import build
    else:
        from build_launch import build
    folder = Path(__file__).resolve().parents[1] / '.cache/build/scanners' / key
    scanner = folder / ('nicotine.exe' if sys.platform == 'win32' else 'nicotine')
    build(runtime, scanner, PLATFORM, development=DEVELOPMENT_MARKER in binary)
    _scanners[key] = scanner
    return scanner


def digest(data):
    return hashlib.sha256(data).hexdigest()


def source_path(path):
    # Match QuickJS's lexical module names; resolving symlinks would change
    # import paths without changing the source that refers to them.
    return Path(os.path.abspath(path))


def compiled_modules(executable, entry, platform):
    result = subprocess.run([str(executable), '--list-modules', f'--platform={platform}', str(entry)],
                            capture_output=True, text=True, encoding='utf-8')
    if result.returncode:
        raise ValueError(f'Cannot resolve module graph for {entry}:\n{result.stderr.strip()}')
    scanned = tuple(dict.fromkeys(source_path(line) for line in result.stdout.splitlines()))
    if not scanned or scanned[0] != entry:
        raise ValueError('Module scanner did not report the entry file')
    return scanned


def selected_modules(path, platform):
    try:
        source = path.read_text(encoding='utf-8')
        selected = platform_imports(source, platform)
        if selected is None:
            selected = dynamic_imports(source, platform)
    except ValueError as error:
        raise ValueError(f'{path}: {error}') from error
    return tuple(source_path(path.parent / name) for name in selected or [])


class ModuleScanner:
    """Share compiler and selector results for one build with unchanged sources."""

    def __init__(self, runtime):
        self.compile = cache(partial(compiled_modules, prepare_scanner(runtime)))
        self.select = cache(selected_modules)


def build_scanner(runtime):
    return runtime if isinstance(runtime, ModuleScanner) else ModuleScanner(runtime)


def module_graph(source, scanner, platform=PLATFORM):
    """Compile static imports and follow reachable local literal imports without executing apps."""
    scanner = build_scanner(scanner)
    paths = {}
    pending = [source_path(source)]
    for entry in pending:
        if entry in paths:
            continue
        for path in scanner.compile(entry, platform):
            if path in paths:
                continue
            paths[path] = None
            pending.extend(scanner.select(path, platform))
    return list(paths)


def encode_files(paths, root, modules):
    """Encode an explicit file inventory, shared by normal and bootstrap builds."""
    files, payload = {}, bytearray()
    for path in dict.fromkeys(paths):
        data = path.read_bytes()
        if path in modules:
            data.decode('utf-8')
        name = path.relative_to(root).as_posix()
        files[name] = dict(offset=len(payload), length=len(data), sha256=digest(data))
        payload.extend(data)
        if path not in modules:
            files[name].update(kind='asset', media_type=mimetypes.guess_type(name)[0] or 'application/octet-stream')
    return bytes(payload), files


def module_pattern_matches(parts, pattern):
    """Match an inventory path with the same component boundaries as glob."""
    if not pattern:
        return not parts
    if pattern[0] == '**':
        return module_pattern_matches(parts, pattern[1:]) or bool(
            parts and module_pattern_matches(parts[1:], pattern))
    return bool(parts and fnmatch.fnmatchcase(parts[0], pattern[0]) and
                module_pattern_matches(parts[1:], pattern[1:]))


def asset_files(directory, metadata):
    excluded = metadata.get('exclude_assets', [])

    def included(path):
        name = Path(os.path.relpath(path, directory)).as_posix()
        return not any(fnmatch.fnmatch(name, pattern) for pattern in excluded)

    for pattern in metadata.get('assets', []):
        if any(char in pattern for char in '*?['):
            matches = sorted(path for path in directory.glob(pattern) if path.is_file())
        else:
            path = directory / pattern
            if not included(path):
                continue
            matches = [path] if path.is_file() else []
        if not matches:
            raise ValueError(f'Asset pattern matched no files in {directory}: {pattern}')
        for path in matches:
            if included(path):
                yield source_path(path)


def declared_files(resource, metadata, scanner, targets, extracted=None):
    """Collect explicit roots owned by an included component, including assets."""
    paths = []
    if 'startup' in metadata:
        name = metadata['startup']
        if not records.safe_path(name) or Path(name).suffix not in ('.js', '.mjs'):
            raise ValueError('Unsafe component startup path: ' + str(name))
        for target in targets:
            paths.extend(module_graph(resource.parent / name, scanner, target))
    for pattern in metadata.get('modules', []):
        if not isinstance(pattern, str) or Path(pattern).is_absolute() or '..' in Path(pattern).parts:
            raise ValueError('Module patterns must name child files')
        matches = sorted(resource.parent.glob(pattern))
        if extracted:
            root, original = extracted
            expected = [root / name for name in original['files']
                        if (root / name).is_relative_to(resource.parent) and
                        module_pattern_matches((root / name).relative_to(resource.parent).parts,
                                               Path(pattern).parts)]
            missing = [path for path in expected if not path.is_file()]
            if missing:
                raise ValueError(f'Module pattern missing included file: {missing[0]}')
            owner = original.get('components', {}).get(resource.relative_to(root).as_posix(), {})
            if not matches and not expected and pattern in owner.get('modules', []):
                # Platform-owned roots omitted by the original selected bundle
                # cannot reappear when rebuilding that same extracted target.
                continue
        if not matches:
            raise ValueError(f'Module pattern matched no files: {pattern}')
        for module in matches:
            if not module.is_file() or module.suffix not in ('.js', '.mjs'):
                raise ValueError(f'Module pattern selected a non-module: {module}')
            # Dynamic child roots retain their component's platform ownership.
            # A collection supporting Windows must not scan/bundle POSIX-only
            # shell applets merely because its module glob matches command.js.
            component = module.parent / 'resource.json'
            owner = json.loads(component.read_text()) if component.is_file() else {}
            for target in targets:
                if target in owner.get('platforms', targets):
                    paths.extend(module_graph(module, scanner, target))
    modules = set(paths)
    paths.extend(asset_files(resource.parent, metadata))
    return paths, modules


def runtime_file_recipes(components):
    """Merge external files owned by the components actually included in a bundle."""
    support = {}
    for metadata in components.values():
        for target, items in metadata.get('runtime_files', {}).items():
            indexed = support.setdefault(target, {})
            for item in items:
                if item['name'] in indexed and indexed[item['name']] != item:
                    raise ValueError(f'Conflicting runtime support file: {item["name"]}')
                indexed[item['name']] = item
    return {target: list(items.values()) for target, items in support.items()}


def referenced_metadata(resource, metadata):
    """Read explicitly referenced ancestor manifests without expanding their roots."""
    result = {}
    references = metadata.get('metadata', [])
    if not isinstance(references, list):
        raise ValueError('Metadata references must be a list')
    for reference in references:
        if not isinstance(reference, str) or not reference or '\0' in reference or Path(reference).is_absolute():
            raise ValueError('Metadata references must be relative ancestor manifests')
        ancestor = source_path(resource.parent / reference)
        if ancestor.name != 'resource.json' or ancestor.parent not in resource.parents or ancestor == resource:
            raise ValueError('Metadata references must name ancestor resource.json files')
        referenced = json.loads(ancestor.read_text())
        if not isinstance(referenced, dict):
            raise ValueError('Referenced component metadata must be an object')
        result[ancestor] = referenced
    return result


def merge_metadata(components, references):
    for path, metadata in references.items():
        if path in components and components[path] != metadata:
            raise ValueError('Conflicting component metadata: ' + str(path))
        components[path] = metadata


def bundle_sources(source, scanner, platform=PLATFORM, _with_paths=False, _expand_collection=True):
    scanner = build_scanner(scanner)
    source = source_path(source)
    sidecar = source.parent / 'resource.json'
    if not sidecar.exists():
        sidecar = source.with_suffix('.json')  # Older source packages.
    app = json.loads(sidecar.read_text()) if sidecar.exists() else {}
    # Extraction also writes the bundle index at its root. If the app itself
    # owns that path, recover its original component metadata for a rebuild.
    if app.get('format') in (2, 3, 4, 5) and 'resource.json' in app.get('components', {}):
        app = app['components']['resource.json']
    supported = app.get('platforms', ['linux', 'macos', 'windows'])
    targets = supported if platform == 'universal' else [platform]
    if not targets or any(target not in ('linux', 'macos', 'windows', 'android', 'ios') or target not in supported for target in targets):
        raise ValueError('Invalid or unsupported platform: ' + platform)
    extracted = None
    for parent in source.parents:
        index = parent / 'resource.json'
        if not index.is_file():
            continue
        original = json.loads(index.read_text())
        if (original.get('format') in (2, 3, 4, 5) and
                original.get('platform') == platform and
                isinstance(original.get('files'), dict) and
                source.relative_to(parent).as_posix() in original['files']):
            if any(not records.safe_path(name) for name in original['files']):
                raise ValueError('Unsafe extracted inventory path')
            extracted = (parent, original)
            break
    paths = list(dict.fromkeys(path for target in targets for path in module_graph(source, scanner, target)))
    modules = set(paths)
    declared, dynamic_modules = declared_files(sidecar, app, scanner, targets, extracted)
    paths.extend(declared)
    modules.update(dynamic_modules)
    icon = None
    if ('title' in app and app.get('interface') != 'console'
            and (app.get('interface') != 'deferred' or app.get('launcher_arguments'))):
        icon = source_path(source.parent / app.get('icon', 'icon.png'))
        if not app.get('icon') and not icon.is_file():
            if extracted and extracted[1].get('icon') in extracted[1]['files']:
                icon = extracted[0] / extracted[1]['icon']
            else:
                icon = Path(__file__).resolve().parents[1] / 'js/nicotine/assets/nicotine.png'
        paths.append(icon)
    applications = [(source_path(sidecar), app)] if sidecar.exists() else []
    support_components = {}
    def needs_runtime_support(metadata):
        ios = platform in ('ios', 'universal') and (
            metadata.get('ios', {}).get('native_frameworks') or
            any(key.endswith('UsageDescription') or key == 'NSBonjourServices'
                for key in metadata.get('plist', {})))
        return metadata.get('runtime_files') or ios
    if _expand_collection and (app.get('bundle_apps') or app.get('runtime_support') == 'all'):
        # An extracted installer has its resolved support components but does not
        # contain every app's sources. Recover that inventory from its own index;
        # read each maintained component manifest so edits remain reviewable.
        for parent in source.parents:
            index = parent / 'resource.json'
            if not index.is_file():
                continue
            metadata = json.loads(index.read_text())
            if metadata.get('format') not in (2, 3, 4, 5) or source_path(parent / metadata.get('entry', '')) != source:
                continue
            for name, component in metadata.get('components', {}).items():
                if needs_runtime_support(component):
                    if not records.safe_path(name):
                        raise ValueError('Unsafe component metadata path: ' + name)
                    resource = parent / name
                    support_components[resource] = json.loads(resource.read_text())
            break
        for manifest_path in sorted(Path(source).parent.parent.glob('*/resource.json')):
            child = json.loads(manifest_path.read_text())
            if manifest_path == sidecar or child.get('bundle_apps'):
                continue
            child_platforms = child.get('platforms', ['linux', 'macos', 'windows'])
            # An empty list retires a standalone app on every target, including
            # universal collections. Shared components remain ordinary imports.
            if not child_platforms or platform != 'universal' and platform not in child_platforms:
                continue
            child_source = manifest_path.parent / child.get('source', 'app.js')
            if not child_source.is_file() or child_source.suffix not in ('.js', '.mjs'):
                continue
            # Expand the collection once; child launchers must not recursively
            # collect one another while discovering shared support dependencies.
            _, child_directory = bundle_sources(child_source, scanner, platform, _with_paths=True, _expand_collection=False)
            child_paths = child_directory.pop('_source_paths')
            # The installer includes support recipes, while Bundle also includes
            # each app's source. Preserve the owning component's original path.
            child_root = child_source
            for _ in Path(child_directory['entry']).parts:
                child_root = child_root.parent
            for name, metadata in child_directory.get('components', {}).items():
                if needs_runtime_support(metadata):
                    support_components[child_root / name] = metadata
            if not app.get('bundle_apps'):
                continue
            paths.extend(child_paths)
            modules.update(path for path, item in zip(child_paths, child_directory['files'].values()) if item.get('kind') != 'asset')
            applications.append((source_path(manifest_path), child))
    paths = list(dict.fromkeys(paths))
    # Discover metadata only for included components. The consolidated directory
    # is an output of bundling, never a shared source registry to maintain.
    components = {**dict(applications), **support_components}
    if platform in ('ios', 'universal'):
        for resource, metadata in support_components.items():
            for framework in metadata.get('ios', {}).get('native_frameworks', []):
                for name in framework['sources']:
                    native_source = source_path(resource.parent / name)
                    if not native_source.resolve().is_relative_to(resource.parent.resolve()) or not native_source.is_file():
                        raise ValueError('Native provider source must be owned by its component')
                    paths.append(native_source)
    expanded_components = set(components)
    def expand_dependencies(resource, metadata):
        """Include explicitly composed components, without their app entry points."""
        references = metadata.get('components', [])
        if not isinstance(references, list):
            raise ValueError('Component references must be a list')
        for reference in references:
            if (not isinstance(reference, str) or not reference or '\0' in reference
                    or Path(reference).is_absolute()):
                raise ValueError('Component references must be relative manifests')
            dependency = source_path(resource.parent / reference)
            if dependency.name != 'resource.json' or not dependency.is_file():
                raise ValueError('Component reference must name an existing resource.json')
            if dependency in expanded_components:
                continue
            owner = json.loads(dependency.read_text())
            if not isinstance(owner, dict):
                raise ValueError('Component metadata must be an object')
            if not any(target in owner.get('platforms', targets) for target in targets):
                continue
            merge_metadata(components, {dependency: owner})
            expanded_components.add(dependency)
            merge_metadata(components, referenced_metadata(dependency, owner))
            declared, dynamic_modules = declared_files(dependency, owner, scanner, targets, extracted)
            paths.extend(declared)
            modules.update(dynamic_modules)
            expand_dependencies(dependency, owner)

    for resource, metadata in list(components.items()):
        merge_metadata(components, referenced_metadata(resource, metadata))
        expand_dependencies(resource, metadata)
    for path in paths:
        for parent in path.parents:
            resource = parent / 'resource.json'
            if resource.exists():
                if resource not in expanded_components:
                    metadata = json.loads(resource.read_text())
                    # The extracted bundle index is the boundary of its source tree.
                    if metadata.get('format') in (2, 3, 4, 5) and isinstance(metadata.get('components'), dict):
                        break
                    if resource in components and components[resource] != metadata:
                        raise ValueError('Conflicting component metadata: ' + str(resource))
                    components[resource] = metadata
                    expanded_components.add(resource)
                    # Ancestor metadata can identify a release without importing
                    # that ancestor's complete collection modules and assets.
                    merge_metadata(components, referenced_metadata(resource, metadata))
                    expand_dependencies(resource, metadata)
                    declared, dynamic_modules = declared_files(resource, metadata, scanner, targets, extracted)
                    paths.extend(declared)
                    modules.update(dynamic_modules)
                break
    if 'android' in targets:
        paths.extend(discover_sources(modules, components, [path for path in paths if path.suffix == '.java']))
    # Reviewed upstream programs are opaque assets. Visiting their package
    # metadata as Nicotine components would change the application's imports.
    reviewed_hashes = {}
    for owner, metadata in applications:
        for item in metadata.get('embedded_assets', []):
            if not any(target in item.get('platforms', targets) for target in targets):
                continue
            if not all(records.safe_path(item.get(key)) for key in ('directory', 'manifest')):
                raise ValueError('Invalid embedded asset declaration')
            asset_root = owner.parent / item['directory']
            manifest_path = owner.parent / item['manifest']
            if not asset_root.resolve().is_relative_to(owner.parent) or not manifest_path.resolve().is_relative_to(owner.parent):
                raise ValueError('Embedded assets must belong to their application')
            manifest_bytes = manifest_path.read_bytes()
            manifest = json.loads(manifest_bytes)
            verify_assets(asset_root, manifest)
            reviewed_hashes[manifest_path] = digest(manifest_bytes)
            for name, record in manifest['files'].items():
                reviewed_hashes[asset_root / name] = record['sha256']
    paths.extend(reviewed_hashes)
    paths = list(dict.fromkeys(paths))
    root = Path(os.path.commonpath([str(path.parent) for path in [*paths, *components]]))
    payload, files = encode_files(paths, root, modules)
    for path, expected in reviewed_hashes.items():
        if files[path.relative_to(root).as_posix()]['sha256'] != expected:
            raise ValueError(f'Reviewed asset changed while bundling: {path}')
    imports = {}
    if sidecar.exists():
        for name, target in json.loads(sidecar.read_text()).get('imports', {}).items():
            if isinstance(target, dict):
                if platform == 'universal':
                    imports[name] = {os_name: source_path(source_path(source).parent / target[os_name]).relative_to(root).as_posix()
                                     for os_name in targets if os_name in target and source_path(source_path(source).parent / target[os_name]) in modules}
                    if not imports[name]:
                        del imports[name]
                    continue
                target = target.get(platform)
                if target is None:
                    continue
            path = source_path(source_path(source).parent / target)
            if path in modules:
                imports[name] = path.relative_to(root).as_posix()
    entry = paths[0].relative_to(root).as_posix()
    if app.get('description'):
        files[entry]['description'] = app['description']
    directory = dict(entry=entry, files=files)
    startups = []
    for resource, metadata in components.items():
        if resource not in expanded_components or 'startup' not in metadata:
            continue
        name = metadata['startup']
        path = source_path(resource.parent / name)
        startups.append(path.relative_to(root).as_posix())
    if len(set(startups)) > 1:
        raise ValueError('Only one application startup module may be declared')
    if startups:
        directory['startup'] = startups[0]
    if app.get('interface'):
        directory['interface'] = app['interface']
    if imports:  # Compatibility for older source packages only.
        directory['imports'] = imports
    if _with_paths:
        directory['_source_paths'] = paths
    if components:
        directory['components'] = {path.relative_to(root).as_posix(): manifest for path, manifest in components.items()}
    support = runtime_file_recipes({path: metadata for path, metadata in components.items()
                                    if path in expanded_components})
    directory['runtime_files'] = {target: [item['name'] for item in items] for target, items in support.items() if target in targets}
    if icon:
        directory['icon'] = icon.relative_to(root).as_posix()
    if platform == 'universal':
        directory['platforms'] = targets
    return bytes(payload), directory


def pack(runtime, source, output, platform=PLATFORM, scanner=None, *, source_only=False, development=False,
         indexes=None):
    runtime = Path(runtime)
    payload, directory = bundle_sources(source, scanner or runtime, platform)
    directory.pop('_source_paths', None)
    source_only = source_only or platform == 'universal'
    binary = UNIVERSAL_HEADER if source_only else runtime.read_bytes()
    return write_bundle(binary, payload, directory, output, platform, source_only=source_only,
                        development=development, indexes=indexes)


def write_bundle(binary, payload, directory, output, platform, *, source_only=False, development=False, indexes=None):
    """The same container writer for launch and all other apps."""
    source_only = source_only or platform == 'universal'
    manifest = dict(format=5, abi='0.1', platform=platform,
                    runtime_sha256=None if source_only else digest(binary), source_sha256=digest(payload), **directory)
    if not source_only and not development:
        if __package__:
            from .runtime_version import recorded_version
        else:
            from runtime_version import recorded_version
        version = recorded_version(binary)
        if version:
            manifest['runtime_version'] = version
    if source_only:
        manifest.update(kind='source', launcher_sha256=digest(binary))
    if development:
        if source_only:
            raise ValueError('Development packaging requires a native development engine')
        require_development_runtime(binary)
        manifest['development'] = True
    else:
        require_release_runtime(binary, 'Package engine')
    output = Path(output)
    existing = matching_index(output, binary, payload, manifest, development=development, indexes=indexes)
    if existing is not None:
        if not source_only:
            reuse_executable(output)
        print(f'Unchanged: {output}', flush=True)
        return existing
    if development:
        packed = records.encode(binary, payload, manifest, file_content, unsigned=True)
    else:
        packed = encode_bundle(binary, payload, manifest)
    output.parent.mkdir(parents=True, exist_ok=True)
    descriptor, name = tempfile.mkstemp(prefix='.' + output.name + '.', dir=output.parent)
    temporary = Path(name)
    try:
        with os.fdopen(descriptor, 'wb') as stream:
            stream.write(packed)
        temporary.chmod(0o755)
        data = temporary.read_bytes()
        index = unpack_bytes(data)[2]
        replace_file(temporary, output)
        if indexes is not None:
            indexes[output] = (digest(data), index)
    finally:
        temporary.unlink(missing_ok=True)
    return index


def matching_index(output, binary, payload, manifest, *, development=False, indexes=None):
    """Return the checked index only when the entire existing bundle matches the inputs."""
    try:
        data = Path(output).read_bytes()
        if not data.endswith(records.MAGIC):
            return None
        if not development:
            if __package__:
                from .bundle_signing import verify_bundle
            else:
                from bundle_signing import verify_bundle
            if not verify_bundle(data):
                return None
        old_binary, old_payload, old = unpack_bytes(data)
        ignored = {'files', 'source_sha256', 'archive', '_source_paths'}
        metadata = lambda value: {key: item for key, item in value.items() if key not in ignored}
        if old_binary != binary or metadata(old) != metadata(manifest):
            return None
        files = manifest['files']
        if set(old['files']) != set(files) | {records.BOOTSTRAP, records.MANIFEST}:
            return None
        bootstrap = (Path(__file__).resolve().parents[1] / 'js/bootstrap.js').read_bytes()
        if file_content(old_payload, old['files'][records.BOOTSTRAP]) != bootstrap:
            return None
        storage = {'offset', 'length', 'compression', 'expanded_length', 'sha256'}
        attributes = lambda value: {key: item for key, item in value.items() if key not in storage}
        for name, item in files.items():
            previous = old['files'][name]
            if (file_content(old_payload, previous) != file_content(payload, item)
                    or attributes(previous) != attributes(item)):
                return None
        if indexes is not None:
            indexes[output] = (digest(data), old)
        return old
    except (OSError, ValueError, KeyError):
        return None


def encode_bundle(binary, payload, manifest):
    """Serialize the file records using a single compressed stream."""
    require_release_runtime(binary, 'Signed bundle engine')
    return records.encode(binary, payload, manifest, file_content)


def unpack(path):
    return unpack_bytes(Path(path).read_bytes())


def read_index(path, indexes=None):
    """Reuse this build's verified index only while the complete on-disk bundle matches."""
    path = Path(path)
    if indexes is None or path not in indexes:
        return unpack(path)[2]
    expected, index = indexes[path]
    if file_sha256(path) != expected:
        raise ValueError(f'Bundle changed during build: {path}')
    return index


def unpack_bytes(data):
    if len(data) < LEGACY_FOOTER.size:
        raise ValueError('Missing footer')
    if data.endswith(records.MAGIC):
        runtime, source, manifest = records.decode(data)
        if manifest.get('kind') == 'source' and (not re.fullmatch(rb'#!/usr/bin/env [A-Za-z][A-Za-z0-9_-]*\n', runtime) or manifest.get('runtime_sha256') is not None):
            raise ValueError('Invalid source launcher')
        expected = manifest.get('launcher_sha256') if manifest.get('kind') == 'source' else manifest.get('runtime_sha256')
        if expected != digest(runtime):
            raise ValueError('Runtime hash mismatch')
        if manifest.get('abi') != '0.1':
            raise ValueError('Unsupported bundle ABI')
        return runtime, source, manifest
    if data.endswith(MAGIC):
        if len(data) < FOOTER.size:
            raise ValueError('Missing format 4 footer')
        size, stored_size, expanded_size, magic = FOOTER.unpack(data[-FOOTER.size:])
        if size > LIMIT or stored_size > LIMIT or expanded_size > LIMIT:
            raise ValueError('Invalid package footer')
        source_start = len(data) - FOOTER.size - size
        directory_start = source_start - stored_size
        codec_at = directory_start - 1
        if codec_at <= 0:
            raise ValueError('Invalid package footer')
        codec = data[codec_at]
        stored = data[directory_start:source_start]
        if codec == 0 and stored_size == expanded_size:
            metadata = stored
        elif codec == 1:
            metadata = file_content(stored, dict(offset=0, length=len(stored), compression='zlib', expanded_length=expanded_size))
        else:
            raise ValueError('Invalid directory compression marker')
        runtime, source = data[:codec_at], data[source_start:source_start + size]
    else:
        size, metadata_size, magic = LEGACY_FOOTER.unpack(data[-LEGACY_FOOTER.size:])
        if magic not in (b'NICOPK03', b'NICOPK02', b'NICOPK01') or size > LIMIT or metadata_size > LIMIT or size + metadata_size + LEGACY_FOOTER.size >= len(data):
            raise ValueError('Invalid package footer')
        boundary = len(data) - LEGACY_FOOTER.size - metadata_size - size
        runtime, source = data[:boundary], data[boundary:boundary + size]
        metadata = data[boundary + size:-LEGACY_FOOTER.size]
    manifest = json.loads(metadata)
    expected_format = int(chr(magic[-1]))
    if manifest.get('format') != expected_format or manifest.get('abi') != '0.1':
        raise ValueError('Unsupported bundle format or ABI')
    universal = manifest.get('platform') == 'universal'
    if universal and (runtime != UNIVERSAL_HEADER or manifest.get('launcher_sha256') != digest(runtime) or manifest.get('runtime_sha256') is not None):
        raise ValueError('Invalid universal launcher')
    if not universal and manifest.get('runtime_sha256') != digest(runtime):
        raise ValueError('Runtime hash mismatch')
    if manifest.get('source_sha256') != digest(source):
        raise ValueError('Source hash mismatch')
    if expected_format == 1:
        source.decode('utf-8')
        return runtime, source, manifest
    files = manifest.get('files')
    if not isinstance(files, dict) or manifest.get('entry') not in files:
        raise ValueError('Missing bundle entry')
    ranges = []
    for name, entry in files.items():
        path = PurePosixPath(name)
        if name in ('resource.json', 'manifest.json') or not name or path.is_absolute() or '..' in path.parts or '\\' in name or ':' in name or path.as_posix() != name:
            raise ValueError('Unsafe module path')
        offset, length = entry['offset'], entry['length']
        if type(offset) is not int or type(length) is not int or offset < 0 or length < 0 or offset + length > len(source):
            raise ValueError('Invalid module range')
        content = file_content(source, entry)
        if entry.get('kind') != 'asset':
            content.decode('utf-8')
        if digest(content) != entry['sha256']:
            raise ValueError('Module hash mismatch')
        ranges.append((offset, offset + length))
    cursor = 0
    # Real child files may share identical storage bytes. Partial overlaps are
    # still invalid; every directory entry's own digest was checked above.
    for start, end in sorted(set(ranges)):
        if start != cursor:
            raise ValueError('Overlapping or unindexed source bytes')
        cursor = end
    if cursor != len(source):
        raise ValueError('Unindexed source bytes')
    return runtime, source, manifest


def file_content(payload, entry):
    """Return original bytes, with bounded decompression and exact framing."""
    offset, length = entry['offset'], entry['length']
    data = payload[offset:offset + length]
    codec = entry.get('compression')
    if codec is None:
        if 'expanded_length' in entry or 'compression' in entry:
            raise ValueError('Expanded length without compression')
        return data
    size = entry.get('expanded_length')
    if codec != 'zlib' or type(size) is not int or not 0 <= size <= LIMIT:
        raise ValueError('Invalid compressed file metadata')
    try:
        decoder = zlib.decompressobj()
        content = decoder.decompress(data, size + 1)
        if len(content) != size or not decoder.eof or decoder.unused_data or decoder.unconsumed_tail:
            raise ValueError('Invalid compressed file length or framing')
        return content
    except zlib.error as error:
        raise ValueError('Invalid compressed file') from error


def verify_checkout_sources(root, payload, index, label):
    """Compare authenticated files and component declarations with maintained source."""
    root = Path(root).resolve()

    def maintained(name):
        path = (root / name).resolve()
        if not path.is_relative_to(root) or not path.is_file():
            raise ValueError(f'{label}: missing checkout source: {name}')
        return path

    for name, item in index['files'].items():
        if name == records.MANIFEST:
            continue
        source = 'js/bootstrap.js' if name == records.BOOTSTRAP else name
        if file_content(payload, item) != maintained(source).read_bytes():
            raise ValueError(f'{label}: source differs from checkout: {name}')
    for name, metadata in index['components'].items():
        if metadata != json.loads(maintained(name).read_text(encoding='utf-8')):
            raise ValueError(f'{label}: component metadata differs from checkout: {name}')


@contextmanager
def extraction_directory(destination):
    directory = Path(destination)
    directory.mkdir(parents=True, exist_ok=False)
    try:
        yield directory
    except BaseException:
        shutil.rmtree(directory)
        raise


def extract(source, manifest, directory):
    with extraction_directory(directory) as directory:
        files = manifest.get('files', {'main.js': dict(offset=0, length=len(source))})
        for name, entry in files.items():
            path = directory / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(file_content(source, entry))
        for name, component in manifest.get('components', {}).items():
            if not records.safe_path(name):
                raise ValueError('Unsafe component metadata path: ' + name)
            path = directory / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(component, indent=2) + '\n')
        (directory / 'resource.json').write_text(json.dumps(manifest, indent=2) + '\n')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='command', required=True)
    notices = sub.add_parser('runtime-assets', help='List or extract engine assets without running it')
    notices.add_argument('runtime')
    notices.add_argument('directory', nargs='?')
    packing = sub.add_parser('pack')
    packing.add_argument('runtime'); packing.add_argument('source'); packing.add_argument('output')
    packing.add_argument('--platform', choices=('linux', 'macos', 'windows', 'android', 'ios', 'universal'), default=PLATFORM)
    packing.add_argument('--scanner-runtime', help='host runtime when cross-packaging another platform')
    packing.add_argument('--source-only', action='store_true', help='omit the engine; preserve the selected source platform')
    packing.add_argument('--development', action='store_true', help='Package unsigned source with a marked development engine only')
    for command in ('inspect', 'extract'):
        action = sub.add_parser(command)
        action.add_argument('package')
        if command == 'extract':
            action.add_argument('directory')
        action.add_argument('--trusted-runtime')
    args = parser.parse_args()
    if args.command == 'runtime-assets':
        try:
            from .embed_licenses import unpack_assets
        except ImportError:
            from embed_licenses import unpack_assets
        assets = unpack_assets(Path(args.runtime).read_bytes())
        print(json.dumps({name: len(data) for name, data in assets.items()}, indent=2))
        if args.directory:
            with extraction_directory(args.directory) as directory:
                for name, data in assets.items():
                    path = directory / name
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(data)
        return
    if args.command == 'pack':
        pack(args.runtime, args.source, args.output, args.platform, args.scanner_runtime,
             source_only=args.source_only, development=args.development)
        return
    runtime, source, manifest = unpack(args.package)
    if args.trusted_runtime and runtime != Path(args.trusted_runtime).read_bytes():
        raise ValueError('Runtime differs from trusted executable')
    print(json.dumps({**manifest, 'runtime_bytes': 0 if manifest.get('kind') == 'source' else len(runtime), 'source_bytes': len(source),
                      'trusted_runtime_matched': bool(args.trusted_runtime)}, indent=2))
    if args.command == 'extract':
        extract(source, manifest, args.directory)


if __name__ == '__main__':
    main()
