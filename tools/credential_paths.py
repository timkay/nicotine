"""Portable operator credentials live in the checkout's ignored private directory."""
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
CREDENTIALS = ROOT / '.credentials'


def apple_config(variable, filename):
    override = os.environ.get(variable)
    if override:
        return Path(override).expanduser().resolve(strict=True)
    path = CREDENTIALS / 'apple' / filename
    return path if path.is_file() else None


def private_path(path):
    """Permit external storage or the ignored credential tree, never tracked files."""
    path = Path(path).expanduser().resolve()
    repository = next((parent for parent in (path, *path.parents)
                       if (parent / '.git').exists()), None)
    if repository is None:
        return path
    if repository != ROOT or not path.is_relative_to(CREDENTIALS):
        raise ValueError('Private files must use the ignored .credentials directory or stay outside Git')
    relative = str(path.relative_to(ROOT))
    ignored = subprocess.run(['git', 'check-ignore', '-q', '--', relative], cwd=ROOT)
    tracked = subprocess.check_output(['git', 'ls-files', '--', relative], cwd=ROOT)
    if ignored.returncode != 0 or tracked:
        raise ValueError('Credential destination must be ignored and contain no tracked files')
    return path
