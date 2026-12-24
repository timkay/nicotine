"""Local signing and verification for Mac applications."""
import os
from pathlib import Path
import struct
import subprocess
import tempfile
import macos_file_signing
from package import unpack
from runtime_policy import require_release_runtime


def run(*args):
    subprocess.run([str(arg) for arg in args], check=True)


def sign(path, identity, entitlements=None):
    path = Path(path)
    engines = [path] if path.is_file() else [item for item in (path / 'Contents/MacOS').iterdir() if item.is_file() and item.suffix != '.nic']
    for engine in engines:
        require_release_runtime(engine.read_bytes(), str(engine))
    if macos_file_signing.enabled():
        macos_file_signing.sign_application(path, identity, entitlements)
    else:
        args = ['codesign', '--force', '--timestamp', '--sign', identity]
        keychain = os.environ.get('NICOTINE_SIGNING_KEYCHAIN')
        if keychain:
            args += ['--keychain', str(Path(keychain).expanduser().resolve(strict=True))]
        if entitlements:
            args += ['--options', 'runtime', '--entitlements', str(entitlements)]
        run(*args, path)
    run('codesign', '--verify', '--deep', '--strict', path)


def engine_bytes(path):
    """Compare native code independently of signatures and LINKEDIT alignment."""
    data = path.read_bytes()
    with tempfile.TemporaryDirectory() as temporary:
        copy = Path(temporary) / 'engine'
        while data.endswith(b'NICOPK05'):
            copy.write_bytes(data)
            data, _, _ = unpack(copy)
        copy.write_bytes(data)
        run('codesign', '--remove-signature', copy)
        data = bytearray(copy.read_bytes())
    if data[:4] != b'\xcf\xfa\xed\xfe':
        raise ValueError('Expected a 64-bit little-endian Mach-O executable')
    offset = 32
    for _ in range(struct.unpack_from('<I', data, 16)[0]):
        command, size = struct.unpack_from('<II', data, offset)
        if size < 8 or offset + size > len(data):
            raise ValueError('Invalid Mach-O load command')
        if command == 0x19 and data[offset + 8:offset + 24].rstrip(b'\0') == b'__LINKEDIT':
            # codesign can change virtual allocation rounding; file bytes still match.
            data[offset + 32:offset + 40] = bytes(8)
        offset += size
    return bytes(data)
