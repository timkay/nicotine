"""Install a completed build artifact, including over a running Windows image."""
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
import uuid


def atomic_copy(source, destination):
    """Copy across filesystems, publishing only the complete file."""
    destination = Path(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent, prefix='.copy-') as staging:
        candidate = Path(staging) / destination.name
        shutil.copy2(source, candidate)
        candidate.replace(destination)


def reuse_executable(output):
    """Maintain an unchanged executable without triggering an in-place reload."""
    if sys.platform == 'win32':
        cleanup_previous(output)
    elif os.name == 'posix':
        mode = output.stat().st_mode & 0o777
        if not mode & 0o111:
            output.chmod(mode | ((mode & 0o444) >> 2))


def cleanup_previous(output):
    """Remove only our saved generations that Windows has released."""
    output = Path(output)
    pattern = re.compile(re.escape('.' + output.name + '.previous-') + r'[0-9a-f]{32}\.old')
    for previous in output.parent.iterdir():
        if not pattern.fullmatch(previous.name):
            continue
        try:
            previous.unlink(missing_ok=True)
        except PermissionError:
            pass  # A running process can still hold this generation open.


def replace_file(source, output):
    """Use atomic replacement normally; rename locked Windows images aside.

    Callers finish writing and validating source before installing it. If the
    second rename fails, restore the previous file and propagate the error.
    """
    source, output = Path(source), Path(output)
    try:
        os.replace(source, output)
    except PermissionError as error:
        if sys.platform != 'win32' or getattr(error, 'winerror', None) not in (5, 32, 33) or not output.is_file():
            raise
        previous = output.with_name(f'.{output.name}.previous-{uuid.uuid4().hex}.old')
        os.rename(output, previous)
        try:
            os.replace(source, output)
        except OSError:
            try:
                os.replace(previous, output)
            except OSError as rollback_error:
                raise OSError(f'Cannot restore {output}; previous build is preserved at {previous}') from rollback_error
            raise
    if sys.platform == 'win32':
        cleanup_previous(output)
