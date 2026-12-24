"""Stage app-owned external source trees bound to a signed bundle manifest."""
import hashlib
import json
from pathlib import Path
import re
if __package__:
    from .publish import directory as publish_directory
else:
    from publish import directory as publish_directory


def external_declarations(metadata, platform):
    for item in metadata.get('external_assets', []):
        if item.get('platforms') and platform not in item['platforms']:
            continue
        name, source, manifest = (item.get(key) for key in ('name', 'directory', 'manifest'))
        if (any(not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9@_.-]+', value) or value in ('.', '..')
                for value in (name, manifest)) or not isinstance(source, str) or not source or
                Path(source).is_absolute() or not re.fullmatch(r'(?:[A-Za-z0-9@_.-]+/)*[A-Za-z0-9@_.-]+', source) or
                any(part in ('.', '..') for part in source.split('/'))):
            raise ValueError('Invalid external app asset declaration')
        yield name, source, manifest


def app_assets(root, app, metadata, directory, platform=None):
    result = []
    for name, source, manifest in external_declarations(metadata, platform or directory.get('platform')):
        app_dir = Path(root) / 'apps' / app
        manifest_path, source_path = app_dir / manifest, app_dir / source
        record = directory['files'].get(f'apps/{app}/{manifest}')
        if not record or hashlib.sha256(manifest_path.read_bytes()).hexdigest() != record['sha256']:
            raise ValueError('External assets do not match the signed bundle manifest')
        verify_assets(source_path, json.loads(manifest_path.read_text()))
        result.append((name, source_path))
    return result


def verify_assets(source, manifest):
    source = Path(source)
    if source.is_symlink() or not source.is_dir() or manifest.get('format') != 1 or not isinstance(manifest.get('files'), dict):
        raise ValueError('Invalid external asset tree or manifest')
    expected = manifest['files']
    actual = set()
    for path in source.rglob('*'):
        if path.is_symlink():
            raise ValueError('External assets contain a symbolic link')
        if path.is_dir():
            continue
        if not path.is_file():
            raise ValueError('Invalid external asset type')
        name = path.relative_to(source).as_posix()
        item = expected.get(name)
        if not isinstance(item, dict) or path.stat().st_size != item.get('bytes'):
            raise ValueError('Unexpected or changed external asset: ' + name)
        if hashlib.sha256(path.read_bytes()).hexdigest() != item.get('sha256'):
            raise ValueError('External asset hash mismatch: ' + name)
        actual.add(name)
    if actual != set(expected):
        raise ValueError('External asset tree is incomplete')


def copy_assets(items, destination):
    destination = Path(destination)
    destination.mkdir(parents=True, exist_ok=True)
    for name, source in items:
        publish_directory(source, destination / name)
