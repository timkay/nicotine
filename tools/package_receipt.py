"""Content receipts for build inputs and outputs."""
import hashlib
import json
from pathlib import Path
from stat import S_IMODE
import tempfile

ROOT = Path(__file__).resolve().parents[1]


def file_sha256(path):
    result = hashlib.sha256()
    with path.open('rb') as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b''):
            result.update(chunk)
    return result.hexdigest()


def contents(paths):
    result = {}
    for item in paths:
        path = Path(item).absolute()
        candidates = [path]
        if path.is_dir():
            candidates.extend(path.rglob('*'))
        for candidate in candidates:
            if candidate.is_symlink():
                entry = {'link': str(candidate.readlink())}
                if candidate.is_file():
                    entry['sha256'] = file_sha256(candidate)
                    entry['mode'] = S_IMODE(candidate.stat().st_mode)
                result[str(candidate)] = entry
            elif candidate.is_file():
                result[str(candidate)] = {'sha256': file_sha256(candidate), 'mode': S_IMODE(candidate.stat().st_mode)}
            elif candidate.is_dir():
                result[str(candidate)] = {'directory_mode': S_IMODE(candidate.stat().st_mode)}
            elif not candidate.exists():
                result[str(candidate)] = None
    return result


class PackageReceipt:
    def __init__(self, identity, inputs, options, outputs):
        self.outputs = list(map(Path, outputs))
        self.inputs = {'files': contents(inputs), 'options': json.loads(json.dumps(options))}
        name = hashlib.sha256(str(Path(identity).absolute()).encode()).hexdigest()
        self.path = ROOT / '.cache/build/packages' / (name + '.json')

    def current(self):
        if not all(path.exists() for path in self.outputs):
            return False
        try:
            previous = json.loads(self.path.read_text())
            return (isinstance(previous, dict)
                    and previous.get('inputs') == self.inputs
                    and previous.get('outputs') == contents(self.outputs))
        except (OSError, ValueError):
            return False

    def save(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        record = {'inputs': self.inputs, 'outputs': contents(self.outputs)}
        with tempfile.TemporaryDirectory(dir=self.path.parent) as staging:
            temporary = Path(staging) / self.path.name
            temporary.write_text(json.dumps(record, sort_keys=True) + '\n')
            temporary.replace(self.path)
