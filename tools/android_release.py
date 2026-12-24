"""Verify Android release receipts and native acceptance before publication."""
if __package__:
    from .build_paths import release_dir
else:
    from build_paths import release_dir
import hashlib
import json
from pathlib import Path
import re
import subprocess
import zipfile
from runtime_policy import require_release_runtime
from app_identity import android_version_code


def signature_entry(name):
    return (name.upper() == 'META-INF/MANIFEST.MF'
            or re.fullmatch(r'META-INF/[^/]+\.(SF|RSA|DSA|EC)', name, re.I) is not None)


def require_arm_native_libraries(archive, *, bundle=False):
    """Reject emulator/native ABIs from a production APK or Play bundle."""
    prefix = 'base/lib/' if bundle else 'lib/'
    pattern = re.compile(r'^(?:[^/]+/)?lib/([^/]+)/' if bundle else r'^lib/([^/]+)/')
    names = archive.namelist()
    abis = {match[1] for name in names if (match := pattern.match(name))}
    if not abis or not abis.issubset({'arm64-v8a', 'armeabi-v7a'}):
        raise ValueError('Production Android artifacts may contain only ARM native libraries')
    if prefix + 'arm64-v8a/libnicotine.so' not in names:
        raise ValueError('Production Android artifact is missing the ARM64 Nicotine engine')


def webview_debug_sockets(listing):
    if 'Inode' not in listing.partition('\n')[0].split():
        raise ValueError('Cannot inspect device Unix sockets')
    return {line.split()[-1] for line in listing.splitlines()[1:]
            if line.strip() and line.split()[-1].startswith('@webview_devtools_remote_')}


def installed_apk_digest(adb, package):
    paths = adb('shell', 'pm', 'path', package).strip().splitlines()
    if len(paths) != 1 or not paths[0].startswith('package:/'):
        raise ValueError('Expected one standalone installed APK for ' + package)
    installed = paths[0].removeprefix('package:')
    checksum = adb('shell', 'sha256sum', installed).split()
    if not checksum:
        raise ValueError('Missing installed APK checksum for ' + package)
    return checksum[0]


def verify_installed_process(adb, package, digest):
    """Verify the installed base APK and check every PID returned for the package."""
    if installed_apk_digest(adb, package) != digest:
        raise ValueError('Installed APK differs from the release candidate')
    pids = adb('shell', 'pidof', package).split()
    if not pids or any(not pid.isdecimal() for pid in pids):
        raise ValueError('No running process for ' + package)
    sockets = webview_debug_sockets(adb('shell', 'cat', '/proc/net/unix'))
    for pid in pids:
        if '@webview_devtools_remote_' + pid in sockets:
            raise ValueError('WebView debugging is enabled for process ' + pid)
    return pids


def inspect_apk(apk, sdk=None):
    tools=Path(sdk or Path.home()/'.local/share/android-sdk')/'build-tools/35.0.0'
    certificates=subprocess.check_output([str(tools/'apksigner'),'verify','--print-certs',str(apk)],text=True)
    signers=re.findall(r'^Signer #\d+ certificate SHA-256 digest: ([a-f0-9]{64})$',certificates,re.M)
    badging=subprocess.check_output([str(tools/'aapt'),'dump','badging',str(apk)],text=True)
    package=re.search(r"^package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'",badging,re.M)
    if not package or len(signers)!=1:raise ValueError('Unsupported Android signing/package metadata')
    return {'package':package[1],'version':package[3],'version_code':int(package[2]),'certificate_sha256':signers[0],
        'debuggable':'application-debuggable' in badging}


def android_release(root, slug, metadata, *, require_acceptance=False):
    return verify_release_directory(release_dir(root, 'android') / slug, slug, metadata,
                                    require_acceptance=require_acceptance)


def verify_release_directory(directory, slug, metadata, *, require_acceptance=False):
    receipt_path=directory/'arm64-v8a-BUILDINFO.json'
    if not receipt_path.exists():return None
    receipt=json.loads(receipt_path.read_text())
    if receipt.get('debug') is not False or receipt.get('signing_mode')!='release':
        raise ValueError('Android development APK cannot be published: '+slug)
    if receipt.get('version')!=metadata['version'] or receipt.get('app')!=slug or receipt.get('abi')!='arm64-v8a':
        raise ValueError('Android release receipt does not match current app/ABI/version: '+slug)
    apk=directory/(slug+'-arm64-v8a-release.apk')
    if not apk.is_file() or hashlib.sha256(apk.read_bytes()).hexdigest()!=receipt.get('sha256'):
        raise ValueError('Android release APK differs from receipt: '+slug)
    actual=inspect_apk(apk)
    settings=metadata.get('android',{})
    package=settings.get('website_package',settings.get('package',metadata['identifier']))
    if actual['debuggable'] or actual['package']!=package or actual['version']!=metadata['version'] or actual['version_code']!=android_version_code(metadata):
        raise ValueError('Android release APK manifest is incompatible: '+slug)
    expected_certificate=settings.get('website_certificate_sha256')
    if expected_certificate and actual['certificate_sha256']!=expected_certificate:
        raise ValueError('Android website signing lineage changed: '+slug)
    if actual['certificate_sha256']!=receipt.get('signer_certificate_sha256'):
        raise ValueError('Android release signing certificate differs from receipt: '+slug)
    with zipfile.ZipFile(apk) as archive:
        require_arm_native_libraries(archive)
        engine=archive.read('lib/arm64-v8a/libnicotine.so')
    require_release_runtime(engine,'Android release engine')
    if require_acceptance:
        path=directory/'ACCEPTANCE.json'
        if not path.exists():raise ValueError('Android native release acceptance is missing: '+slug)
        acceptance=json.loads(path.read_text())
        expected={'status':'passed','version':metadata['version'],'apk_sha256':receipt['sha256'],
            'certificate_sha256':actual['certificate_sha256'],'engine_sha256':hashlib.sha256(engine).hexdigest(),
            'published_lineage_verified':True,'webview_debugging_disabled':True}
        if any(acceptance.get(key)!=value for key,value in expected.items()):
            raise ValueError('Android native acceptance does not bind this exact release APK: '+slug)
    return apk,receipt
