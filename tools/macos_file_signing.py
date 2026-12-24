"""Optional rcodesign backend using existing identities from credential files.

NICOTINE_APPLE_FILE_SIGNING names a private JSON configuration. No password is
read into Python or passed on a command line. Apple tools still verify output.
"""
import json
from pathlib import Path
import subprocess

from credential_paths import apple_config


def configuration():
    path = apple_config('NICOTINE_APPLE_FILE_SIGNING', 'file-signing.json')
    if path is None:
        return None
    return path.parent, json.loads(path.read_text())


def file_distribution_identity():
    config = configuration()
    if config is None or 'ios_distribution' not in config[1]:
        return None
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.serialization import pkcs12
    from cryptography.x509.oid import NameOID

    base, settings = config
    identity = settings['ios_distribution']
    password = (base / identity['password_file']).read_bytes().splitlines()[0]
    key, certificate, _ = pkcs12.load_key_and_certificates((base / identity['p12']).read_bytes(), password)
    if key is None or certificate is None:
        raise ValueError('Missing Apple Distribution private key or certificate')
    name = certificate.subject.get_attributes_for_oid(NameOID.COMMON_NAME)[0].value
    return certificate.fingerprint(hashes.SHA1()).hex().upper(), name


def enabled():
    return apple_config('NICOTINE_APPLE_FILE_SIGNING', 'file-signing.json') is not None


def signer_name():
    return 'rcodesign' if enabled() else 'codesign'


def command(purpose, path, entitlements=None):
    base, config = configuration()

    def file(value):
        candidate = Path(value).expanduser()
        return str((candidate if candidate.is_absolute() else base / candidate).resolve(strict=True))

    identity = config[purpose]
    args = [file(config['rcodesign']), 'sign']
    if 'p12' in identity and 'pem_files' not in identity:
        args += ['--p12-file', file(identity['p12']),
                 '--p12-password-file', file(identity['password_file'])]
    elif identity.get('pem_files') and 'p12' not in identity:
        for pem in identity['pem_files']:
            args += ['--pem-file', file(pem)]
    else:
        raise ValueError('File signing requires either a P12/password file or PEM files')
    # rcodesign defaults to Apple's timestamp server. Keep timestamping enabled.
    if entitlements:
        if purpose == 'application':
            args += ['--code-signature-flags', 'runtime']
        args += ['--entitlements-xml-file', str(entitlements)]
    return [*args, str(path)]


def sign_application(path, identity, entitlements=None):
    subprocess.run(command('application', path, entitlements), check=True)
    result = subprocess.run(['codesign', '--display', '--verbose=4', str(path)],
                            check=True, capture_output=True, text=True)
    if 'Authority=' + identity not in (result.stdout + result.stderr).splitlines():
        raise ValueError('Signed application does not use the requested identity')


def sign_installer(path, identity):
    subprocess.run(command('installer', path), check=True)
    result = subprocess.run(['pkgutil', '--check-signature', str(path)],
                            check=True, capture_output=True, text=True)
    if not any(line.strip() == '1. ' + identity for line in result.stdout.splitlines()):
        raise ValueError('Signed installer does not use the requested identity')
