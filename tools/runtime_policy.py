"""Release gates inspect native engine bytes, independent of names and locations."""
import hashlib
from pathlib import Path
import tarfile
import zipfile

try:
    from . import records
except ImportError:
    import records

DEVELOPMENT_MARKER = b'NICOTINE_DEVELOPMENT_RUNTIME'
# Retired source-capable engines predate the embedded development marker.
LEGACY_DEVELOPMENT_SHA256 = {
    '1a374328363ab38ba1ad56c6775a894286f7e1027c5b86927525b01ca1c402e5',
    '8382d90c088ce120ba8c5a3259f44011fbfa038cb5e055e0680a0842b2c81f25',
    'd7367a51746fb63956e1928a39484f63c6566c27f5c0bccb0e1b6ee29c978674',
}


def native_engine(data):
    for _ in range(8):
        if hashlib.sha256(data).hexdigest() in LEGACY_DEVELOPMENT_SHA256:
            raise ValueError('Retired unmarked development runtime must not be distributed')
        if not data.endswith(records.MAGIC):
            return data
        data, _, _ = records.decode(data)
    raise ValueError('Runtime container nesting exceeds its bound')


def require_release_runtime(data, label='runtime'):
    try:
        engine = native_engine(data)
    except ValueError as error:
        raise ValueError(f'{label}: {error}') from error
    if DEVELOPMENT_MARKER in engine:
        raise ValueError(f'{label}: development runtime must not be packaged, signed or published')


def require_bare_macos_runtime(data, label='runtime'):
    require_release_runtime(data, label)
    if data[:4] != b'\xcf\xfa\xed\xfe' or data[-8:-2] == b'NICOPK':
        raise ValueError(f'{label}: expected a bare release Mach-O runtime')


def require_development_runtime(data):
    if DEVELOPMENT_MARKER not in native_engine(data):
        raise ValueError('Development tools require an explicitly marked development runtime')


def check_delivery(path):
    """Check native files inside portable desktop/mobile archives before upload.

    DMGs are checked on their native signing host against the same runtime gate;
    their accepted signing receipts bind the complete DMG hash at publication.
    Source-only bundles are unpacked to their script launcher, not scanned as C.
    """
    path = Path(path)
    native_headers = (b'\x7fELF', b'MZ', b'\xcf\xfa\xed\xfe', b'\xfe\xed\xfa\xcf', b'\xca\xfe\xba\xbe')

    def inspect_member(name, member):
        header = member.read(4)
        if header.startswith(native_headers):
            require_release_runtime(header + member.read(), f'{path}:{name}')

    if path.suffix in ('.zip', '.apk', '.ipa', '.msix'):
        with zipfile.ZipFile(path) as archive:
            for item in archive.infolist():
                if not item.is_dir():
                    with archive.open(item) as member:
                        inspect_member(item.filename, member)
    elif path.name.endswith(('.tar.gz', '.tgz')):
        with tarfile.open(path, 'r:gz') as archive:
            for item in archive:
                if item.isfile():
                    with archive.extractfile(item) as member:
                        inspect_member(item.name, member)
    elif path.is_file() and path.suffix in ('', '.exe', '.nic'):
        require_release_runtime(path.read_bytes(), str(path))
