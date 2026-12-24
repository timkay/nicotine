"""Build and inspect app-owned iOS frameworks without changing the shared engine.

App manifests may declare ios.native_frameworks with name, sources and frameworks.
Sources are relative to the owning app; compiled adapters and reviewed source ship
alongside app.nic. Apple system frameworks remain external dependencies.
"""
import hashlib
import json
from pathlib import Path
import plistlib
import re
import struct
import subprocess

MACHO = {b'\xcf\xfa\xed\xfe', b'\xce\xfa\xed\xfe', b'\xfe\xed\xfa\xcf', b'\xfe\xed\xfa\xce'}


def native_file(path):
    with path.open('rb') as stream:
        header = stream.read(8)
    if header[:4] in MACHO:
        return True
    # Universal Mach-O and Java class files share CAFEBABE. A fat executable
    # needs an architecture table; Java's minor/major version is not that table.
    if len(header) == 8 and header[:4] in (b'\xca\xfe\xba\xbe', b'\xbe\xba\xfe\xca'):
        count = struct.unpack('>I' if header[:4] == b'\xca\xfe\xba\xbe' else '<I', header[4:])[0]
        return 0 < count <= 32 and path.stat().st_size >= 8 + count * 20
    return False


def specifications(app_dir, configuration):
    result = []
    names = set()
    for item in configuration.get('native_frameworks', []):
        name = item['name']
        if not re.fullmatch(r'[A-Za-z][A-Za-z0-9_]*', name) or name in names:
            raise ValueError('Invalid or duplicate app framework name')
        names.add(name)
        sources = []
        for value in item['sources']:
            path = (app_dir / value).resolve()
            if not path.is_relative_to(app_dir.resolve()) or path.suffix not in ('.m', '.c', '.mm') or not path.is_file():
                raise ValueError('Framework sources must be existing app-owned C/Objective-C files')
            sources.append(path)
        frameworks = item.get('frameworks', [])
        if not sources or any(not re.fullmatch(r'[A-Za-z][A-Za-z0-9]*', name) for name in frameworks):
            raise ValueError('Invalid native framework inputs')
        result.append(dict(name=name, sources=sources, frameworks=frameworks))
    return result


def composition(root, index):
    """Resolve native providers from the reviewed component graph, once each."""
    root = root.resolve()
    providers, permissions, names = [], {}, set()
    minimum = '16.0'
    for resource, metadata in sorted(index.get('components', {}).items()):
        owner = (root / resource).resolve()
        if not owner.is_relative_to(root.resolve()) or owner.name != 'resource.json':
            raise ValueError('Invalid native component path')
        configuration = metadata.get('ios', {})
        if configuration.get('entitlements'):
            raise ValueError('Native provider entitlements require explicit provisioning support')
        declared_minimum = configuration.get('minimum_version', '16.0')
        if not re.fullmatch(r'\d+(?:\.\d+){0,2}', declared_minimum):
            raise ValueError('Invalid minimum iOS version')
        minimum = max((minimum, declared_minimum), key=lambda value: tuple(map(int, value.split('.'))))
        for key, value in metadata.get('plist', {}).items():
            if key.endswith('UsageDescription'):
                if not isinstance(value, str) or not value.strip():
                    raise ValueError('Invalid permission usage description')
                permissions.setdefault(key, [])
                if value not in permissions[key]:
                    permissions[key].append(value)
            elif key == 'NSBonjourServices':
                if not isinstance(value, list) or any(not isinstance(item, str) for item in value):
                    raise ValueError('Invalid Bonjour service declaration')
                permissions.setdefault(key, [])
                permissions[key] = sorted(set(permissions[key]) | set(value))
        for item in specifications(owner.parent, configuration):
            if item['name'] in names:
                raise ValueError('Conflicting native framework owners: ' + item['name'])
            names.add(item['name'])
            if not metadata.get('identifier'):
                raise ValueError('Native provider requires a stable component identifier')
            source_hashes = {}
            for source in item['sources']:
                name = source.relative_to(root).as_posix()
                if name not in index['files']:
                    raise ValueError('Native adapter source must be included as a reviewed component asset: ' + name)
                digest = hashlib.sha256(source.read_bytes()).hexdigest()
                if index['files'][name].get('sha256') != digest:
                    raise ValueError('Native adapter source differs from reviewed bundle hash: ' + name)
                source_hashes[name] = digest
            declaration = next(value for value in configuration['native_frameworks'] if value['name'] == item['name'])
            interface = declaration.get('interface_version', 1)
            if not isinstance(interface, int) or isinstance(interface, bool) or interface < 1:
                raise ValueError('Invalid native interface version')
            providers.append(dict(item, owner=metadata['identifier'], component=resource,
                                  interface_version=interface, source_hashes=source_hashes,
                                  minimum_version=declared_minimum))
    plist = {key: value if key == 'NSBonjourServices' else ' '.join(value)
             for key, value in permissions.items()}
    return dict(providers=providers, plist=plist, minimum_version=minimum)


def framework_binaries(application):
    """Validate supported flat embedded frameworks using their own metadata."""
    application = Path(application)
    result = {}
    folder = application / 'Frameworks'
    if folder.exists():
        for framework in sorted(folder.iterdir()):
            if framework.is_symlink() or not framework.is_dir() or framework.suffix != '.framework':
                raise ValueError('Only flat app-owned frameworks are supported')
            info = plistlib.loads((framework / 'Info.plist').read_bytes())
            name = info.get('CFBundleExecutable', '')
            if name != framework.stem or not re.fullmatch(r'[A-Za-z][A-Za-z0-9_]*', name):
                raise ValueError('Framework executable differs from framework name')
            binary = framework / name
            if not binary.is_file() or not native_file(binary):
                raise ValueError('Missing native framework executable')
            result[binary.relative_to(application).as_posix()] = binary
    app_info = plistlib.loads((application / 'Info.plist').read_bytes())
    executable = app_info.get('CFBundleExecutable', '')
    if not executable or Path(executable).name != executable:
        raise ValueError('Invalid application executable name')
    allowed = set(result) | {executable}
    for path in application.rglob('*'):
        relative = path.relative_to(application).as_posix()
        if path.is_symlink():
            raise ValueError('Symlinks are not supported in iOS app packages')
        if path.suffix in ('.appex', '.dylib') or (path.suffix == '.framework' and path.parent != folder):
            raise ValueError('Unsupported nested executable placement')
        if path.is_file():
            if native_file(path) and relative not in allowed:
                raise ValueError('Unlisted native executable: ' + relative)
    return result


def compile_frameworks(application, app_dir, configuration, sdk, arch, identifier, composed=None):
    result = {}
    inventory = []
    for item in composed['providers'] if composed is not None else specifications(app_dir, configuration):
        name = item['name']
        directory = application / 'Frameworks' / (name + '.framework')
        directory.mkdir(parents=True)
        sdk_path = subprocess.check_output(['xcrun', '--sdk', sdk, '--show-sdk-path'], text=True).strip()
        minimum = item.get('minimum_version', configuration.get('minimum_version', '16.0'))
        target = f'{arch}-apple-ios{minimum}' + ('-simulator' if sdk == 'iphonesimulator' else '')
        binary = directory / name
        command = ['xcrun', '--sdk', sdk, 'clang', '-target', target, '-isysroot', sdk_path,
                   '-dynamiclib', '-fobjc-arc', '-fblocks', '-O2', '-Wall', '-Wextra',
                   '-Wno-deprecated-declarations', '-install_name', f'@rpath/{name}.framework/{name}',
                   '-o', str(binary), *map(str, item['sources'])]
        for framework in item['frameworks']:
            command += ['-framework', framework]
        subprocess.run(command, check=True)
        info = dict(CFBundleExecutable=name, CFBundleIdentifier=identifier + '.' + name,
                    CFBundleName=name, CFBundlePackageType='FMWK', CFBundleVersion='1',
                    CFBundleShortVersionString='1.0', MinimumOSVersion=minimum,
                    CFBundleSupportedPlatforms=['iPhoneSimulator' if sdk == 'iphonesimulator' else 'iPhoneOS'])
        (directory / 'Info.plist').write_bytes(plistlib.dumps(info))
        result[binary.relative_to(application).as_posix()] = hashlib.sha256(binary.read_bytes()).hexdigest()
        if composed is not None:
            inventory.append({key: item[key] for key in
                ('name', 'owner', 'component', 'interface_version', 'source_hashes', 'frameworks', 'minimum_version')} |
                dict(binary=binary.relative_to(application).as_posix(), pre_sign_sha256=result[binary.relative_to(application).as_posix()]))
    if composed is not None:
        receipt = dict(format=1, sdk=sdk, architecture=arch, minimum_version=composed['minimum_version'],
                       permissions=composed['plist'], entitlements={}, providers=inventory)
        (application / 'native-capabilities.json').write_text(json.dumps(receipt, indent=2) + '\n')
    return result
