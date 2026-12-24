"""Read collected Windows MSIX releases without executing Windows code.

The native signing receipt binds the package hash. Publication additionally
checks the archive, manifest, authenticated companion and release runtime here.
This does not replace SignTool's native signature/trust verification.
"""
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import subprocess
import xml.etree.ElementTree as ET
import zipfile


if __package__:
    from .bundle_signing import verify_bundle
    from .package import unpack_bytes, verify_checkout_sources
    from .runtime_policy import require_release_runtime
else:
    from bundle_signing import verify_bundle
    from package import unpack_bytes, verify_checkout_sources
    from runtime_policy import require_release_runtime

FOUNDATION = 'http://schemas.microsoft.com/appx/manifest/foundation/windows10'
UAP10 = 'http://schemas.microsoft.com/appx/manifest/uap/windows10/10'
MAX_PACKAGE = 128 * 1048576
MAX_EXPANDED = 512 * 1048576


def package_replacements(values):
    """Explicit app=published-name authorizations, never a global bypass."""
    result = {}
    for value in values or []:
        app, separator, identity = value.partition('=')
        if (not separator or not re.fullmatch(r'[a-z0-9][a-z0-9-]*', app) or
                not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9.-]*', identity) or app in result):
            raise ValueError('Expected a unique APP=PREVIOUS_PACKAGE_ID: ' + value)
        result[app] = identity
    return result


def package_replacement(previous, current, authorized_previous):
    """A renamed package is a new installation, not an installed-app upgrade."""
    if not previous or previous != authorized_previous or previous == current:
        raise ValueError('MSIX replacement must name the exact published previous identity')
    return {'previous_package_identity': previous, 'package_identity': current,
            'new_installation_required': True}


def package_version(value):
    if not isinstance(value, str) or not re.fullmatch(r'(0|[1-9]\d*)(\.(0|[1-9]\d*)){3}', value):
        raise ValueError('MSIX package version requires four decimal components')
    parts = tuple(map(int, value.split('.')))
    if max(parts) > 65535:
        raise ValueError('MSIX package version component exceeds 65535')
    return parts


def windows_app_component(index, slug):
    component = index.get('components', {}).get(f'apps/{slug}/resource.json')
    platform = index.get('platform')
    supports_windows = platform == 'windows' or (platform == 'universal' and 'windows' in index.get('platforms', []))
    if (not component or index.get('kind') != 'source' or not supports_windows or
            index.get('entry') != f"apps/{slug}/{component.get('source', 'app.js')}"):
        raise ValueError('Signed companion metadata does not identify the selected Windows app: ' + slug)
    return component


def windows_release(directory, slug, metadata=None, *, sources_root=None):
    """Return (package, companion manifest, catalog fields), or None if absent."""
    folder = Path(directory) / 'msix' / slug
    receipt_path = folder / 'verification.json'
    if not receipt_path.is_file():
        return None
    receipt = json.loads(receipt_path.read_text(encoding='utf-8'))
    if (receipt.get('status') != 'signed and verified' or
            receipt.get('schema_validation') is not True or
            receipt.get('unpack_comparison') is not True or receipt.get('app') != slug):
        raise ValueError('Windows release lacks verified signing/packaging receipt: ' + slug)
    name = receipt.get('package', '')
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]*\.msix', name):
        raise ValueError('Invalid MSIX package filename: ' + slug)
    path = folder / name
    if path.stat().st_size > MAX_PACKAGE:
        raise ValueError('MSIX exceeds the updater download limit: ' + slug)
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    if digest != receipt.get('package_sha256'):
        raise ValueError('MSIX package differs from its signing receipt: ' + slug)
    identity = receipt.get('identity', {})
    package_version(identity.get('Version'))
    if (not re.fullmatch(r'[A-Za-z0-9.-]{3,50}', identity.get('Name', '')) or
            not identity.get('Publisher') or identity['Publisher'] == 'CN=Nicotine Provisional' or
            identity['Name'].startswith('Nicotine.NonRelease.')):
        raise ValueError('MSIX release requires a production package identity: ' + slug)
    runtime_version = receipt.get('runtime_version', '')
    if not re.fullmatch(r'\d+(?:\.\d+)+', runtime_version):
        raise ValueError('MSIX receipt is missing the packaged runtime version: ' + slug)
    with zipfile.ZipFile(path) as archive:
        members = archive.infolist()
        names = [item.filename for item in members]
        if (len(names) != len(set(name.casefold() for name in names)) or
                sum(item.file_size for item in members) > MAX_EXPANDED):
            raise ValueError('MSIX has duplicate members or exceeds expanded size limit')
        for name in names:
            relative = PurePosixPath(name)
            if relative.is_absolute() or '..' in relative.parts or '\\' in name or ':' in name:
                raise ValueError('Invalid MSIX member path: ' + name)
        required = {'app.exe', 'app.exe.nic', 'AppxManifest.xml', 'AppxSignature.p7x'}
        if not required <= set(names):
            raise ValueError('MSIX is missing its runtime, companion, manifest or signature')
        files = receipt.get('files', {})
        if not {'app.exe', 'app.exe.nic', 'AppxManifest.xml'} <= files.keys():
            raise ValueError('MSIX receipt is missing staged file hashes')
        for name, expected in files.items():
            if name not in names or hashlib.sha256(archive.read(name)).hexdigest() != expected:
                raise ValueError('MSIX member differs from receipt: ' + name)
        runtime = archive.read('app.exe')
        companion = archive.read('app.exe.nic')
        if (hashlib.sha256(runtime).hexdigest() != receipt.get('runtime_sha256') or
                hashlib.sha256(companion).hexdigest() != receipt.get('companion_sha256')):
            raise ValueError('MSIX runtime or companion hash differs from receipt')
        if not runtime.startswith(b'MZ'):
            raise ValueError('MSIX runtime is not a Windows executable')
        require_release_runtime(runtime, str(path) + ':app.exe')
        if not verify_bundle(companion):
            raise ValueError('MSIX companion signature verification failed')
        _, payload, manifest = unpack_bytes(companion)
        component = windows_app_component(manifest, slug)
        if sources_root is not None:
            verify_checkout_sources(sources_root, payload, manifest, path)
        if component.get('version') != receipt.get('app_version'):
            raise ValueError('MSIX companion identity/version differs from receipt: ' + slug)
        if metadata is not None and component != metadata:
            raise ValueError('Rebuild ' + slug + ': MSIX app metadata differs from source')
        expected_name = component.get('windows', {}).get('msix', {}).get('name', component['identifier'])
        if expected_name != identity['Name']:
            raise ValueError('MSIX package identity differs from app metadata: ' + slug)
        xml = ET.fromstring(archive.read('AppxManifest.xml'))
        namespace = {'f': FOUNDATION}
        actual = xml.find('f:Identity', namespace)
        application = xml.find('f:Applications/f:Application', namespace)
        if (actual is None or any(actual.get(key) != identity.get(key) for key in ('Name', 'Publisher', 'Version')) or
                actual.get('ProcessorArchitecture') != receipt.get('architecture') or
                receipt.get('architecture') not in ('x64', 'x86', 'arm64') or
                application is None or application.get('Id') != 'App' or application.get('Executable') != 'app.exe'):
            raise ValueError('MSIX manifest differs from the release receipt: ' + slug)
        arguments = component.get('launcher_arguments', [])
        expected_parameters = subprocess.list2cmdline(arguments) if arguments else None
        if application.get(f'{{{UAP10}}}Parameters') != expected_parameters:
            raise ValueError('MSIX launch arguments differ from the signed app: ' + slug)
        execution_alias = None
        if (component.get('interface') == 'console' or
                component.get('interface') == 'deferred' and not component.get('launcher_arguments')):
            aliases = [element.get('Alias') for element in application.iter()
                       if element.tag.endswith('}ExecutionAlias')]
            execution_alias = next((alias for alias in aliases if alias == slug + '.exe'), None)
            if not execution_alias:
                raise ValueError('Console MSIX is missing its command execution alias: ' + slug)
    fields = dict(platform='windows', format='msix', version=component['version'],
                  package_version=identity['Version'], package_identity=identity['Name'],
                  publisher=identity['Publisher'], application_id='App', executable='app.exe',
                  architecture=receipt['architecture'], runtime_version=runtime_version,
                  bytes=path.stat().st_size, sha256=digest)
    if execution_alias:
        fields['execution_alias'] = execution_alias
    return path, manifest, fields
