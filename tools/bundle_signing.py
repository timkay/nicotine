#!/usr/bin/env python3
"""Sign bundle payloads with a private key in the ignored .credentials directory.

Initialize once: python3 tools/bundle_signing.py init
Override the private-key location with NICOTINE_BUNDLE_SIGNING_KEY.
Requires Python cryptography >=43 for deterministic P-256 signatures.
"""
import argparse
import os
import struct
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
MAGIC = b'NICSIG01'
BLOCK_SIZE = 72
DOMAIN = b'Nicotine bundle signature v1\0'
PUBLIC_KEY = ROOT / 'src/bundle-public.pem'


def key_path():
    return Path(os.environ.get('NICOTINE_BUNDLE_SIGNING_KEY',
                ROOT / '.credentials/signing/bundle-private.pem'))


def signature_block(payload):
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec, utils
    key = serialization.load_pem_private_key(key_path().read_bytes(), password=None)
    public = serialization.load_pem_public_key(PUBLIC_KEY.read_bytes())
    if not isinstance(key, ec.EllipticCurvePrivateKey) or not isinstance(key.curve, ec.SECP256R1):
        raise ValueError('Bundle signing requires a P-256 key')
    if key.public_key().public_numbers() != public.public_numbers():
        raise ValueError('Private signing key does not match the runtime trusted public key')
    signature = key.sign(DOMAIN + payload, ec.ECDSA(hashes.SHA256(), deterministic_signing=True))
    r, s = utils.decode_dss_signature(signature)
    return MAGIC + r.to_bytes(32, 'big') + s.to_bytes(32, 'big')


def prefix_size(data, payload_start):
    if payload_start >= BLOCK_SIZE and data[payload_start-BLOCK_SIZE:payload_start-BLOCK_SIZE+8] == MAGIC:
        return payload_start - BLOCK_SIZE
    return payload_start


def verify_bundle(data):
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec, utils
    if len(data) < 128 or data[-8:] != b'NICOPK05':
        return False
    stored = struct.unpack_from('<Q', data, len(data) - 56)[0]
    start = len(data) - 56 - stored
    if start < BLOCK_SIZE or data[start-BLOCK_SIZE:start-BLOCK_SIZE+8] != MAGIC:
        return False
    raw = data[start-64:start]
    signature = utils.encode_dss_signature(int.from_bytes(raw[:32], 'big'), int.from_bytes(raw[32:], 'big'))
    key = serialization.load_pem_public_key(PUBLIC_KEY.read_bytes())
    try:
        key.verify(signature, DOMAIN + data[start:], ec.ECDSA(hashes.SHA256()))
    except (InvalidSignature, ValueError):
        return False
    return True


def initialize():
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    path = key_path()
    if PUBLIC_KEY.exists():
        raise ValueError('Trusted public key already exists; never silently replace a release identity')
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    key = ec.generate_private_key(ec.SECP256R1())
    private = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                serialization.NoEncryption())
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, 'wb') as stream:
        stream.write(private)
    PUBLIC_KEY.write_bytes(key.public_key().public_bytes(serialization.Encoding.PEM,
                          serialization.PublicFormat.SubjectPublicKeyInfo))
    point = key.public_key().public_bytes(serialization.Encoding.X962,
                                         serialization.PublicFormat.UncompressedPoint)
    header = '/* Public release identity. Private key is never stored in the repository. */\n'
    header += 'static const unsigned char bundle_public_key[65] = {\n'
    for offset in range(0, len(point), 13):
        header += '    ' + ', '.join(f'0x{byte:02x}' for byte in point[offset:offset+13]) + ',\n'
    (ROOT / 'src/bundle-public-key.h').write_text(header + '};\n')
    print('Created trusted public key and private signing key in private credential storage.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['init', 'sign-stdin'])
    args = parser.parse_args()
    if args.command == 'init':
        initialize()
    else:
        sys.stdout.buffer.write(signature_block(sys.stdin.buffer.read()))
