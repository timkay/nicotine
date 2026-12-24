"""Publish complete directory artifacts while retaining the previous good copy."""
from pathlib import Path
import shutil

if __package__:
    from .file_lock import file_lock
else:
    from file_lock import file_lock

PUBLICATION_LOCK = Path(__file__).resolve().parents[1] / '.cache/build/directory-publication.lock'


def directory(source, destination):
    source, destination = Path(source), Path(destination)
    source = source.resolve()
    destination = destination.parent.resolve() / destination.name
    if source == destination or source in destination.parents or destination in source.parents:
        raise ValueError('Publication requires separate source and destination trees')
    destination.parent.mkdir(parents=True, exist_ok=True)
    staging = destination.with_name('.' + destination.name + '.staging')
    previous = destination.with_name('.' + destination.name + '.previous')
    with file_lock(PUBLICATION_LOCK):
        if destination.is_symlink() or (destination.exists() and not destination.is_dir()):
            raise ValueError(f'Expected a directory at {destination}')
        # Recover an interruption between the two directory renames.
        if previous.exists() and not destination.exists():
            previous.replace(destination)
        if staging.exists():
            shutil.rmtree(staging)
        try:
            shutil.copytree(source, staging, symlinks=True)
            if previous.exists():
                shutil.rmtree(previous)
            if destination.exists():
                destination.replace(previous)
            try:
                staging.replace(destination)
            except BaseException:
                if previous.exists() and not destination.exists():
                    previous.replace(destination)
                raise
        finally:
            if staging.exists():
                shutil.rmtree(staging)
        if previous.exists():
            shutil.rmtree(previous)
