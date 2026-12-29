#!/usr/bin/env python3
"""Compare a standard single-ABI Android package with a trusted host and staged sources."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import re
from zipfile import ZipFile

from bundle_signing import verify_bundle
from package import file_content, unpack_bytes, verify_checkout_sources


def inventory(archive):
    names = set(archive.namelist())
    if len(names) != len(archive.infolist()):
        raise ValueError('Duplicate APK entry')
    if json.loads(archive.read('assets/android-artifacts.json')) != []:
        raise ValueError('Bundled Android dependencies')
    return names


def check(apk, reference, root):
    with ZipFile(apk) as archive, ZipFile(reference) as trusted:
        names = inventory(archive)
        expected = inventory(trusted)
        libraries = [n for n in expected if n.startswith('lib/')]
        if len(libraries) != 1 or not re.fullmatch('lib/[^/]+/libnicotine[.]so', libraries[0]):
            raise ValueError('Expected one standard runtime library in the reference')
        fixed = {'classes.dex', *libraries}
        fixed.update(n for n in expected if n.startswith('assets/runtime-source/'))
        for name in sorted(fixed):
            data = archive.read(name)
            if data != trusted.read(name):
                raise ValueError('Different runtime component: ' + name)
            if name == 'classes.dex' or name in libraries:
                print(sha256(data).hexdigest(), name)
        for name in names - fixed:
            if name in {'AndroidManifest.xml', 'resources.arsc', 'assets/app.nic',
                        'assets/catalog-url.txt', 'assets/android-artifacts.json'}:
                continue
            if re.fullmatch(r'META-INF/(MANIFEST[.]MF|[\w-]+\.(SF|RSA|EC|DSA))', name):
                continue
            if name.startswith('res/') and name.endswith('.png') and archive.read(name).startswith(b'\x89PNG\r\n\x1a\n'):
                continue
            raise ValueError('Unreviewed APK entry: ' + name)
        source = archive.read('assets/app.nic')
    if not verify_bundle(source):
        raise ValueError('Invalid source signature')
    header, payload, index = unpack_bytes(source)
    if header != b'Nicotine Android source bundle\n' or index['platform'] != 'android':
        raise ValueError('Unexpected source bundle')
    verify_checkout_sources(root, payload, index, str(apk))
    for name, entry in index['files'].items():
        data = file_content(payload, entry)
        path = Path(name)
        if path.suffix == '.png' and data.startswith(b'\x89PNG\r\n\x1a\n'):
            continue
        if path.suffix not in {'.js', '.mjs', '.json', '.html', '.css', '.md', '.txt',
                               '.java', '.xml', '.svg'} and not path.name.startswith('LICENSE'):
            raise ValueError('Unreviewed bundle file: ' + name)
        if b'\x00' in data:
            raise ValueError('Unexpected binary content: ' + name)
        data.decode('utf-8')
    print(index['entry'], len(index['files']), 'files checked against staged sources')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('apk', type=Path)
    parser.add_argument('--reference', required=True, type=Path)
    parser.add_argument('--source', required=True, type=Path)
    args = parser.parse_args()
    check(args.apk, args.reference, args.source)
