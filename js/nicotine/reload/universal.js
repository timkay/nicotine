// Trusted, fixed Python program: inspect the zipapp without importing its code.
export const validateUniversal = String.raw`
"""Check a replacement zipapp without executing any code stored in it."""
import hashlib
import json
import sys
import zipfile

LIMIT = 128 * 1024 * 1024
with zipfile.ZipFile(sys.argv[1]) as archive:
    files = archive.infolist()
    if len(files) > 128 or sum(item.file_size for item in files) > LIMIT:
        raise ValueError('Universal package exceeds validation limits')
    if len({item.filename for item in files}) != len(files):
        raise ValueError('Duplicate archive members')
    if archive.testzip() is not None:
        raise ValueError('Invalid archive checksum')
    # Python needs this entry even when every manifest payload is intact.
    # compile checks syntax without executing the replacement launcher.
    compile(archive.read('__main__.py'), '__main__.py', 'exec')
    manifest = json.loads(archive.read('universal.json'))
    if manifest.get('format') != 1 or not manifest.get('runtimes'):
        raise ValueError('Invalid universal manifest')
    members = [manifest['app']]
    for runtime in manifest['runtimes'].values():
        members.extend([runtime, *runtime.get('files', [])])
    for member in members:
        data = archive.read(member['path'])
        if len(data) != member['bytes'] or hashlib.sha256(data).hexdigest() != member['sha256']:
            raise ValueError('Invalid payload: ' + member['path'])
`;
