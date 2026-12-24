#!/usr/bin/env python3
"""Remove older versions of the same delivery format in one folder.

Preview by default; --apply deletes obsolete archives and their checksum entries.
App directories, runtimes, and archives in other platform folders are preserved.
"""
import argparse
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
ARCHIVE = re.compile(r'(.+?)-v?(\d+(?:\.\d+)+)(?:-macos)?\.(zip|dmg|pkg|ipa|nic|tgz|tar\.gz)$')


def obsolete_archives(folder, app=None, incoming=()):
    groups = {}
    # A versioned symlink can point back to the very archive being retired.
    paths = {path for path in folder.iterdir() if not path.is_symlink() and path.is_file()} if folder.is_dir() else set()
    paths.update(folder / name for name in incoming)
    for path in paths:
        match = ARCHIVE.fullmatch(path.name)
        if match and (app is None or match[1] == app):
            groups.setdefault((match[1], match[3]), []).append((tuple(map(int, match[2].split('.'))), path))
    obsolete = []
    for (name, kind), entries in groups.items():
        latest = max(version for version, _ in entries)
        # macOS packages replaced disk images. A disk image can never retire a package.
        latest_package = max((version for version, _ in groups.get((name, 'pkg'), [])), default=())
        latest_tgz = max((version for version, _ in groups.get((name, 'tgz'), [])), default=())
        obsolete.extend(path for version, path in entries
                        if version < latest or (kind == 'tar.gz' and version <= latest_tgz)
                        or (kind == 'dmg' and version <= latest_package))
    return sorted(obsolete)


def remove_archives(paths):
    for path in paths:
        path.unlink()
    for folder in {path.parent for path in paths}:
        checksum = folder / 'SHA256SUMS'
        if checksum.exists():
            removed = {path.name for path in paths if path.parent == folder}
            lines = checksum.read_text().splitlines(keepends=True)
            checksum.write_text(''.join(line for line in lines
                                       if line.rstrip('\n').split('  ', 1)[-1] not in removed))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    build = ROOT / 'build'
    # A packaged app can contain intentionally versioned resources. Only the
    # immediate platform outputs belong to this cleanup command.
    folders = (build / name for name in ('linux', 'macos', 'windows', 'android', 'ios'))
    paths = sorted(path for folder in folders if not folder.is_symlink() and folder.is_dir()
                   for path in obsolete_archives(folder))
    for path in paths:
        print(('Remove ' if args.apply else 'Would remove ') + str(path.relative_to(ROOT)))
    if args.apply:
        remove_archives(paths)
    print(f'{len(paths)} obsolete archives')


if __name__ == '__main__':
    main()
