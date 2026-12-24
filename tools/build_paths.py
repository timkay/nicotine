"""Keep runnable development builds separate from release preparation."""
import json
import os
import tempfile
from pathlib import Path

PLATFORMS = {'linux', 'macos', 'windows', 'android', 'ios', 'universal'}


def release_dir(root, platform):
    if platform not in PLATFORMS:
        raise ValueError('Unknown platform: ' + platform)
    return Path(root) / 'deploy' / platform


def play_apk_dir(root, apk_root=None):
    if apk_root is not None:
        return release_dir(apk_root, 'android')
    return Path(root) / '.cache/android-play/apks'


def output_dir(root, platform):
    if os.environ.get('NICOTINE_RELEASE') == '1':
        return release_dir(root, platform)
    if platform not in PLATFORMS:
        raise ValueError('Unknown platform: ' + platform)
    if platform == 'universal':
        return Path(root) / '.cache' / 'nicotine-universal'
    return Path(root) / 'build' / platform


def temporary_output(relative):
    """Platform-relative working files excluded from delivery inventories."""
    return not relative.parts or any(part.startswith('.') for part in relative.parts) or relative.name.endswith('.tmp')


def temporary_test_directory(root, prefix):
    """Keep disposable test installs outside the development apps and release inventories."""
    directory = Path(root) / '.cache' / 'tests'
    directory.mkdir(parents=True, exist_ok=True)
    return tempfile.TemporaryDirectory(dir=directory, prefix=prefix)


def atomic_json(path, value):
    """Publish a complete build receipt through a same-filesystem rename."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=path.parent, prefix='.receipt-') as staging:
        temporary = Path(staging) / path.name
        temporary.write_bytes((json.dumps(value, indent=2) + '\n').encode('utf-8'))
        temporary.replace(path)
