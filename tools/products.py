"""Mount pinned product repositories at the logical paths used by Nicotine.

Run python3 tools/products.py after cloning or updating Nicotine. Products
remain independent Git repositories. Only links are created under apps/.
"""
import argparse
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[1]


def git(root, *args):
    return subprocess.check_output(['git', *args], cwd=root).decode().strip()


def pins(root, ref='HEAD'):
    if not (root / '.git').exists() or not (root / '.gitmodules').is_file():
        return {}
    entries = git(root, 'ls-tree', ref, 'products/').splitlines()
    return {Path(name).name: meta.split()[2] for line in entries
            for meta, name in [line.split('\t', 1)] if meta.startswith('160000 commit ')}


def mounted(root, *, clean=False, ref='HEAD'):
    for name, commit in pins(root, ref).items():
        repo = root / 'products' / name
        if not (repo / '.git').exists():
            raise ValueError(f'Missing {name}. Run python3 tools/products.py')
        if clean and (git(repo, 'rev-parse', 'HEAD') != commit or git(repo, 'status', '--porcelain')):
            raise ValueError(f'{name} differs from its committed release pin')
        yield repo, commit


def app_paths(root, *, clean=False):
    """Expose Git-owned files under their logical bundle names, without .git or caches."""
    for repo, _ in mounted(root, clean=clean):
        for name in git(repo, 'ls-files', '-z', '--cached', '--others',
                        '--exclude-standard', '--', 'apps').split('\0'):
            if not name:
                continue
            path = root / name
            if not path.is_file() and not (repo / name).exists():
                continue
            if not path.is_file() or not path.samefile(repo / name):
                raise ValueError(f'Incorrect mount for {name}. Run python3 tools/products.py')
            yield name


def export_apps(root, destination, ref):
    """git archive omits submodules. Export their exact trees, never a dirty checkout."""
    for repo, commit in mounted(root, ref=ref):
        with tempfile.TemporaryFile() as archive:
            subprocess.run(['git', 'archive', '--format=tar', commit, '--', 'apps'],
                           cwd=repo, stdout=archive, check=True)
            archive.seek(0)
            with tarfile.open(fileobj=archive) as contents:
                for item in contents:
                    if not (item.isdir() or item.isfile()) or (destination / item.name).is_file():
                        raise ValueError('Unexpected product export member: ' + item.name)
                contents.extractall(destination, filter='data')


def mount(root, update=True):
    if update:
        subprocess.run(['git', 'submodule', 'update', '--init', '--', 'products'], cwd=root, check=True)
    for repo, _ in mounted(root):
        links = [(root / 'apps' / p.parent.name, p.parent)
                 for p in sorted((repo / 'apps').glob('*/resource.json'))]
        # Node resolves test modules relative to real paths, unlike QuickJS.
        if (root / 'js').is_dir():
            links.append((repo / 'js', root / 'js'))
        for path, source in links:
            if os.path.lexists(path):
                if path.is_dir() and path.samefile(source):
                    continue
                raise FileExistsError(f'Preserving existing path {path}. Check its contents first.')
            if sys.platform == 'win32':
                subprocess.run(['cmd', '/c', 'mklink', '/J', str(path), str(source)], check=True)
            else:
                path.symlink_to(os.path.relpath(source, path.parent), target_is_directory=True)
            print(f'{path.relative_to(root)} -> {source.relative_to(root)}')
    return len(list(app_paths(root)))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--offline', action='store_true', help='Use existing product checkouts without fetching')
    options = parser.parse_args()
    print(f'{mount(ROOT, not options.offline)} product files mounted')
