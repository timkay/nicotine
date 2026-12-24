"""Executable and source companion names for macOS GUI bundles."""
from pathlib import Path
import plistlib


def engine_name(info):
    name = info.get('CFBundleName')
    if (not isinstance(name, str) or not name.strip() or name in ('.', '..')
            or any(char in '/:\\' or ord(char) < 32 for char in name)):
        raise ValueError(f'Invalid macOS bundle name: {name!r}')
    return name


def engine_path(bundle):
    contents = Path(bundle) / 'Contents'
    info = plistlib.loads((contents / 'Info.plist').read_bytes())
    return contents / 'MacOS' / engine_name(info)


def companion_path(bundle):
    engine = engine_path(bundle)
    return engine.parent.parent / 'Resources' / (engine.name + '.nic')


def launcher_name(name, arguments):
    return name + '-launcher' if arguments else name
