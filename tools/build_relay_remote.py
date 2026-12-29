#!/usr/bin/env python3
"""Build Relay Remote: Nicotine JavaScript UI/helper and Android services.

python3 tools/build_relay_remote.py [--install --serial DEVICE]
Uses Android SDK API 35/build-tools 35.0.0, javac and checksum-pinned D8.
Compiler/build caches live in .cache; debug APKs live in build/android/relay-remote.
--release --signing PRIVATE_JSON uses the existing release key and writes the
standard deploy/android/relay-remote receipt. The existing app
signing identity must be retained; no release keys are created or rotated.
Native acceptance and tools/deploy.py publication remain separate steps.
"""
import argparse
import hashlib
import json
import os
import re
from pathlib import Path
from app_identity import android_version_code
from package import bundle_sources, module_graph, write_bundle
import shutil
import subprocess
import urllib.request
import zipfile
import xml.etree.ElementTree as ET
from build_android import android_artifacts, merge_dependency_manifests
from build_paths import release_dir
from android_release import inspect_apk
from runtime_policy import require_release_runtime

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / 'apps/relay-remote'
R8 = '9.5.28'
R8_SHA256 = '38a9ffaaebbd17d1514e3ecbff5a85b989bb13c551b9e224c7409514eea84ff5'


def release_signing(args):
    """Resolve a pinned existing signer; passwords never enter command arguments."""
    environment = dict(os.environ)
    if args.signing:
        private = json.loads(args.signing.expanduser().read_text())
        key = Path(private['keystore']).expanduser()
        alias = private['alias']
        fingerprint = private['certificate_sha256']
        environment[args.store_pass_env] = private['password']
        environment[args.key_pass_env] = private['password']
    else:
        if not args.keystore or not args.key_alias or not args.certificate_sha256:
            raise ValueError('--release requires --signing or --keystore, --key-alias and --certificate-sha256')
        key, alias, fingerprint = args.keystore.expanduser(), args.key_alias, args.certificate_sha256
    if not key.is_file(): raise FileNotFoundError('Existing release keystore is missing')
    if not re.fullmatch('[a-f0-9]{64}', fingerprint): raise ValueError('Pin the release certificate SHA-256')
    for name in (args.store_pass_env, args.key_pass_env):
        if name not in environment: raise ValueError('Missing signing password environment variable: ' + name)
    certificate = subprocess.check_output(['keytool', '-exportcert', '-keystore', str(key),
        '-alias', alias, '-storepass:env', args.store_pass_env], env=environment)
    if hashlib.sha256(certificate).hexdigest() != fingerprint:
        raise ValueError('Release key differs from the pinned signing certificate')
    signer = ['--ks', str(key), '--ks-key-alias', alias,
        '--ks-pass', 'env:' + args.store_pass_env, '--key-pass', 'env:' + args.key_pass_env]
    options = signer + ['--debuggable-apk-permitted', 'false']
    return options, environment, fingerprint


def dex_compiler():
    target = ROOT / '.cache/toolchains' / ('r8-' + R8 + '.jar')
    if not target.is_file():
        target.parent.mkdir(parents=True, exist_ok=True)
        url = f'https://dl.google.com/dl/android/maven2/com/android/tools/r8/{R8}/r8-{R8}.jar'
        temporary = target.with_suffix('.download')
        with urllib.request.urlopen(url, timeout=60) as incoming, temporary.open('wb') as outgoing:
            shutil.copyfileobj(incoming, outgoing)
        if hashlib.sha256(temporary.read_bytes()).hexdigest() != R8_SHA256:
            raise ValueError('D8/R8 checksum mismatch')
        temporary.replace(target)
    if hashlib.sha256(target.read_bytes()).hexdigest() != R8_SHA256:
        raise ValueError('Cached D8/R8 checksum mismatch')
    return target


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--sdk', type=Path, default=Path(os.environ.get('ANDROID_HOME', Path.home() / '.local/share/android-sdk')))
    parser.add_argument('--target-sdk', type=int, default=35, help='Use 36 or newer for a Play candidate; desktop sideload default remains 35')
    parser.add_argument('--install', action='store_true')
    parser.add_argument('--serial')
    parser.add_argument('--runtime-cache', type=Path, default=ROOT / '.cache/build/android/runtime')
    parser.add_argument('--scanner-runtime', type=Path, default=ROOT / 'build/linux/nicotine')
    parser.add_argument('--delivery-root', type=Path, help='Override the APK output parent directory')
    parser.add_argument('--work-dir', type=Path, help='Separate mutable compiler outputs for a release variant')
    parser.add_argument('--abis', nargs='+', choices=['arm64-v8a','x86_64'], default=['arm64-v8a'])
    parser.add_argument('--release', action='store_true')
    parser.add_argument('--signing', type=Path, help='Private existing upload.json configuration; never printed')
    parser.add_argument('--keystore', type=Path)
    parser.add_argument('--key-alias')
    parser.add_argument('--certificate-sha256')
    parser.add_argument('--store-pass-env', default='ANDROID_RELEASE_STORE_PASSWORD')
    parser.add_argument('--key-pass-env', default='ANDROID_RELEASE_KEY_PASSWORD')
    args = parser.parse_args()
    if args.target_sdk < 31: parser.error('Relay Remote requires target SDK 31 or newer')
    if args.install and not args.serial: parser.error('--install requires --serial')
    if args.release and args.abis != ['arm64-v8a']:
        parser.error('Release APKs require exactly arm64-v8a; x86_64 is for local tests')
    if not args.release and any([args.signing, args.keystore]):
        parser.error('Release signing options require --release')
    cache = args.work_dir or ROOT / '.cache/build/relay-remote-kotlin'
    cache.mkdir(parents=True, exist_ok=True)
    output = (args.delivery_root or (release_dir(ROOT, 'android') if args.release else ROOT / 'build/android')).resolve() / 'relay-remote'
    output.mkdir(parents=True, exist_ok=True)
    android = args.sdk / 'platforms/android-35/android.jar'
    tools = args.sdk / 'build-tools/35.0.0'
    metadata = json.loads((APP / 'resource.json').read_text())
    release = release_signing(args) if args.release else None
    # Keep this cache path to preserve the existing development signing key.
    java_classes, dex = [cache / name for name in ('java', 'dex')]
    for directory in (java_classes, dex):
        shutil.rmtree(directory, ignore_errors=True)
        directory.mkdir()
    def run(*command):
        subprocess.run(list(map(str, command)), check=True, cwd=ROOT)
    java_sources = [ROOT / 'src/java/org/nicotine/runtime/Bridge.java',
        *sorted((ROOT / 'js/nicotine/android/java').rglob('*.java')),
        *sorted((APP / 'java').rglob('*.java'))]
    manifest = cache / 'AndroidManifest.xml'
    version = metadata['version']
    code = android_version_code(metadata)
    manifest_source = (APP / 'AndroidManifest.xml').read_text().replace('@VERSION@', version).replace('@VERSION_CODE@', str(code)).replace('@PACKAGE@', metadata['android']['package'])
    if args.release: manifest_source = manifest_source.replace('android:debuggable="true"', 'android:debuggable="false"')
    manifest_root = ET.fromstring(manifest_source)
    bundles = cache / 'assets'
    if bundles.exists():
        shutil.rmtree(bundles)
    bundles.mkdir()
    for name, entry in [('app', APP / 'app.js'), ('helper', APP / 'helper/main.js')]:
        payload, index = bundle_sources(entry, args.scanner_runtime, 'android')
        if name == 'app':
            jars, _, manifests, resources_dirs, packages = android_artifacts(index, cache, bundles, args.abis)
            merge_dependency_manifests(manifest_root, manifests)
            ET.ElementTree(manifest_root).write(manifest, encoding='utf-8', xml_declaration=True)
        write_bundle(b'Nicotine Android source bundle\n', payload, index, bundles / (name + '.nic'), 'android')
    modules = module_graph(APP / 'adb/pair.js', args.scanner_runtime, 'android')
    sources = {path.relative_to(ROOT).as_posix(): path.read_text() for path in modules}
    (bundles / 'pair.json').write_text(json.dumps(sources))
    shutil.copyfile(ROOT / 'js/tweetnacl/LICENSE', bundles / 'tweetnacl-LICENSE')
    libraries = {abi: args.runtime_cache / 'apk-libs' / abi / 'libnicotine.so' for abi in args.abis}
    for abi, library in libraries.items():
        if not library.is_file(): raise FileNotFoundError('Missing Android engine: ' + str(library))
        runtime = library.read_bytes()
        if b'Java_org_nicotine_runtime_Bridge_callWorker' not in runtime:
            raise ValueError(f'Rebuild the {abi} Android runtime with tools/build_android_runtime.py --abis {abi}')
        if args.release: require_release_runtime(runtime, str(library))
    resources = cache / 'res/drawable'
    resources.mkdir(parents=True, exist_ok=True)
    shutil.copy2(APP / 'icon.png', resources / 'app_icon.png')
    compiled = cache / 'icon-resources.zip'
    run(tools / 'aapt2', 'compile', '--dir', resources.parent, '-o', compiled)
    linked = cache / 'linked.apk'
    overlays = []
    for number, folder in enumerate(resources_dirs):
        dependency = cache / f'resources-{number}.zip'
        run(tools / 'aapt2', 'compile', '--dir', folder, '-o', dependency)
        overlays.extend(['-R', dependency])
    generated = cache / 'generated'
    shutil.rmtree(generated, ignore_errors=True)
    generated.mkdir()
    extras = ['--extra-packages', ':'.join(sorted(set(packages)))] if packages else []
    run(tools / 'aapt2', 'link', '--auto-add-overlay', '-I', android, '--manifest', manifest,
        '--min-sdk-version', '31', '--target-sdk-version', str(args.target_sdk), '-A', bundles,
        '--java', generated, *extras, *overlays, '-R', compiled, '-o', linked)
    run('javac', '--release', '8', '-Xlint:-options', '-classpath', android, '-d', java_classes, *java_sources, *sorted(generated.rglob('*.java')))
    jar = cache / 'application.jar'
    with zipfile.ZipFile(jar, 'w') as archive:
        for path in java_classes.rglob('*.class'):
            archive.write(path, path.relative_to(java_classes))
    run('java', '-cp', dex_compiler(), 'com.android.tools.r8.D8', '--lib', android, '--min-api', '31', '--output', dex, jar, *jars)
    with zipfile.ZipFile(linked, 'a', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        archive.write(dex / 'classes.dex', 'classes.dex')
        for abi, library in libraries.items(): archive.write(library, 'lib/' + abi + '/libnicotine.so')
        # Preserve all maintained app and dependency source in the distributed APK.
        for path in sorted(APP.rglob('*')):
            if path.is_file(): archive.write(path, 'assets/source/' + path.relative_to(APP).as_posix())
    if args.release:
        apk = output / 'relay-remote-arm64-v8a-release.apk'
    else: apk = output / ('relay-remote-' + '-'.join(args.abis) + '-debug.apk')
    run(tools / 'zipalign', '-f', '4', linked, apk)
    if args.release:
        options, environment, certificate = release
        subprocess.run([str(tools / 'apksigner'), 'sign', *options, str(apk)], cwd=ROOT, env=environment, check=True)
        actual = inspect_apk(apk, args.sdk)
        if actual['debuggable'] or actual['certificate_sha256'] != certificate or actual['version'] != version or actual['package'] != metadata['android']['package']:
            raise ValueError('Signed release identity or manifest differs from the requested release')
    else:
        key = cache / 'development.jks'
        if not key.exists():
            run('keytool', '-genkeypair', '-keystore', key, '-storepass', 'android', '-keypass', 'android',
                '-alias', 'relay-remote', '-dname', 'CN=Nicotine Relay Remote Development', '-validity', '3650',
                '-keyalg', 'RSA', '-keysize', '2048')
            key.chmod(0o600)
        run(tools / 'apksigner', 'sign', '--ks', key, '--ks-pass', 'pass:android', '--key-pass', 'pass:android', apk)
    receipt = {'version':version, 'target_sdk':args.target_sdk, 'engine':'Nicotine Android JNI', 'd8':R8, 'development':not args.release,
        'native_sources':[str(path.relative_to(ROOT)) for path in java_sources],
        'runtime_sha256':{abi:hashlib.sha256(library.read_bytes()).hexdigest() for abi,library in libraries.items()},
        'pair_modules_sha256':hashlib.sha256((bundles / 'pair.json').read_bytes()).hexdigest(),
        'bundles':{name:hashlib.sha256((bundles / (name + '.nic')).read_bytes()).hexdigest() for name in ['app','helper']},
        'apk':str(apk.relative_to(ROOT) if apk.is_relative_to(ROOT) else apk), 'sha256':hashlib.sha256(apk.read_bytes()).hexdigest()}
    if args.release:
        receipt.update(app='relay-remote', abi='arm64-v8a', abis=args.abis, debug=False, signing_mode='release',
            signer_certificate_sha256=certificate, native_acceptance='pending')
        (output / 'arm64-v8a-BUILDINFO.json').write_text(json.dumps(receipt, indent=2) + '\n')
    else:
        (output / 'BUILDINFO.json').write_text(json.dumps(receipt, indent=2) + '\n')
    print(json.dumps(receipt), flush=True)
    if args.install:
        # Android can restore a visible task asynchronously after replacement.
        # Stop it before installing so that restoration cannot race our launch.
        run('adb', '-s', args.serial, 'shell', 'am', 'force-stop', metadata['android']['package'])
        run('adb', '-s', args.serial, 'install', '-r', apk)
        run('adb', '-s', args.serial, 'shell', 'am', 'start', '-W', '-f', '0x30000000', '-n',
            metadata['android']['package'] + '/' + metadata['android']['activity'])


if __name__ == '__main__':
    main()
