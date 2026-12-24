"""Record versions of trusted build runtimes for offline bundle inspection.

Run: python3 tools/runtime_version.py build/linux/nicotine
This executes the supplied build runtime; never use it on untrusted downloads.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

try:
    from .file_lock import file_lock
    from .runtime_policy import native_engine, require_release_runtime
except ImportError:
    from file_lock import file_lock
    from runtime_policy import native_engine, require_release_runtime

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / '.cache/build/runtime-versions.json'


def engine_hash(binary):
    return hashlib.sha256(native_engine(binary)).hexdigest()


def read_receipts():
    try:
        return json.loads(CACHE.read_text())
    except FileNotFoundError:
        return {}


def recorded_version(binary):
    if CACHE.is_file():
        key = engine_hash(binary)
        with file_lock(CACHE.with_suffix('.lock')):
            return read_receipts().get(key)
    return None


def ensure_recorded(path):
    if not recorded_version(path.read_bytes()):
        record(path)


def record(path, version=None, sha256=None):
    path = Path(path).resolve()
    binary = path.read_bytes()
    require_release_runtime(binary, str(path))
    key = engine_hash(binary)
    if version is not None:
        if not re.fullmatch(r'\d+(?:\.\d+)+', version) or key != sha256:
            raise ValueError('Remote runtime version receipt does not match engine hash')
    else:
        if __package__:
            from .package import prepare_scanner
        else:
            from package import prepare_scanner
        scanner = prepare_scanner(path)
        if scanner != path and engine_hash(scanner.read_bytes()) != key:
            raise ValueError(f'Build scanner does not match its runtime: {path}')
        result = subprocess.run([str(scanner), '--version'], check=True, capture_output=True,
                                text=True, timeout=15)
        match = re.search(r'^nicotine v(\d+(?:\.\d+)+) / ABI ', result.stdout, re.MULTILINE)
        if not match:
            raise ValueError('Build runtime did not report its independent version')
        version = match[1]
        if path.read_bytes() != binary:
            raise ValueError(f'Build runtime changed while reading its version: {path}')
    CACHE.parent.mkdir(parents=True, exist_ok=True)
    with file_lock(CACHE.with_suffix('.lock')):
        versions = read_receipts()
        if versions.get(key) != version:
            versions[key] = version
            temporary = CACHE.with_suffix('.tmp')
            temporary.write_text(json.dumps(versions, indent=2) + '\n')
            temporary.replace(CACHE)
    print('Recorded runtime v' + version)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('runtime', type=Path)
    parser.add_argument('--version', help='Version attested by a trusted native build host')
    parser.add_argument('--sha256', help='Native engine hash from that authenticated build report')
    args = parser.parse_args()
    if bool(args.version) != bool(args.sha256):
        parser.error('--version and --sha256 must be supplied together')
    record(args.runtime, args.version, args.sha256)
