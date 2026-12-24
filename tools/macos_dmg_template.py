"""Find reusable installer layouts, including explicitly renamed applications."""
from pathlib import Path
import re
import subprocess
import tempfile

try:
    from .replace_file import atomic_copy
except ImportError:
    from replace_file import atomic_copy

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / '.cache/build/macos-dmgs/templates'


def preserve(path, cache=CACHE):
    target = cache / path.name
    atomic_copy(path, target)
    return target


def recover_tracked(output, names, cache):
    # A prior cleanup may predate template preservation. Recover only a tracked
    # delivery at the current commit, into cache, never back into release output.
    try:
        relative = output.resolve().relative_to(ROOT)
    except ValueError:
        return
    listing = subprocess.run(['git', 'ls-tree', 'HEAD', str(relative) + '/'],
                             cwd=ROOT, capture_output=True, text=True, check=True).stdout.splitlines()
    files = []
    for entry in listing:
        metadata, _, path = entry.partition('\t')
        if metadata.startswith(('100644 blob ', '100755 blob ')):
            files.append(path)
    for name in names:
        candidates = [path for path in files if re.fullmatch(re.escape(name) + r'-\d+(?:\.\d+)*\.dmg', Path(path).name)]
        if not candidates:
            continue
        selected = max(candidates, key=lambda path: tuple(map(int, Path(path).stem[len(name) + 1:].split('.'))))
        cache.mkdir(parents=True, exist_ok=True)
        destination = cache / Path(selected).name
        with tempfile.TemporaryDirectory(dir=cache, prefix='.recover-') as staging:
            temporary = Path(staging) / destination.name
            with temporary.open('wb') as stream:
                subprocess.run(['git', 'show', 'HEAD:' + selected], cwd=ROOT, stdout=stream, check=True)
            temporary.replace(destination)
        return destination, name + '.app'


def select(output, name, manifest, cache=CACHE):
    names = [name] + [old for old in manifest.get('replaces', [])
                      if isinstance(old, str) and re.fullmatch(r'[a-z0-9][a-z0-9-]*', old)]
    for candidate in names:
        pattern = re.compile(re.escape(candidate) + r'-(\d+(?:\.\d+)*)\.dmg')
        paths = [path for directory in (output, cache) for path in directory.glob(candidate + '-*.dmg')
                 if pattern.fullmatch(path.name) and path.is_file()]
        if paths:
            path = max(paths, key=lambda path: tuple(map(int, pattern.fullmatch(path.name)[1].split('.'))))
            return path, candidate + '.app'
    recovered = recover_tracked(output, names, cache)
    if recovered:
        return recovered
    raise RuntimeError(f'No existing DMG template for {name}; create its first installer on Mac')
