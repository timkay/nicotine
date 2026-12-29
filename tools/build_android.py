#!/usr/bin/env python3
"""Build reviewable Android APKs; debug by default, pinned release via build_android_release.py.

Component-owned Android dependencies are fetched by pinned SHA-256. libffi is
compiled from the same separately obtained source used by desktop engine builds.
"""
from runtime_policy import require_release_runtime, require_development_runtime

if __package__:
    from .build_paths import release_dir
else:
    from build_paths import release_dir
import argparse
from app_identity import platform_identifier, android_version_code
import copy
import hashlib
import json
import ipaddress
import os
import platform
import re
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
import zipfile
from urllib.parse import urlparse
from urllib.request import urlopen

from package import bundle_sources, write_bundle
from package_receipt import PackageReceipt, file_sha256
from java_dependencies import validate_classes

ROOT = Path(__file__).resolve().parents[1]
ANDROID = 'http://schemas.android.com/apk/res/android'
ET.register_namespace('android', ANDROID)


def run(*args, cwd=ROOT, env=None):
    command = [str(value) for value in args]
    print('+', ' '.join(command), flush=True)
    subprocess.run(command, cwd=cwd, env=env, check=True)


def compile_engine(sdk, ndk, ffi_source, abi, output, *, development=False):
    triple = {'arm64-v8a': 'aarch64-linux-android', 'x86_64': 'x86_64-linux-android'}[abi]
    host = {'Linux': 'linux-x86_64', 'Darwin': 'darwin-x86_64'}.get(platform.system())
    if host is None:
        raise ValueError('Build Android on Linux, macOS, or inside WSL')
    toolchain = ndk / 'toolchains/llvm/prebuilt' / host / 'bin'
    ffi_build = output / abi / 'ffi'
    ffi_build.mkdir(parents=True, exist_ok=True)
    environment = dict(os.environ, CC=str(toolchain / (triple + '26-clang')),
                       AR=str(toolchain / 'llvm-ar'), RANLIB=str(toolchain / 'llvm-ranlib'),
                       CFLAGS='-O2 -fPIC')
    if not (ffi_build / 'Makefile').exists():
        run(ffi_source / 'configure', '--host=' + triple, '--disable-shared', '--enable-static',
            '--with-pic', '--disable-docs', cwd=ffi_build, env=environment)
    run('make', '-j4', cwd=ffi_build, env=environment)
    build = output / abi / 'engine'
    run('cmake', '-S', ROOT, '-B', build, '-DNICOTINE_JNI=ON', '-DNICOTINE_DEVELOPMENT=' + ('ON' if development else 'OFF'), '-DCMAKE_BUILD_TYPE=Release',
        '-DCMAKE_TOOLCHAIN_FILE=' + str(ndk / 'build/cmake/android.toolchain.cmake'),
        '-DANDROID_ABI=' + abi, '-DANDROID_PLATFORM=android-26',
        '-DFFI_INCLUDE_DIR=' + str(ffi_build / 'include'),
        '-DFFI_LIBRARY=' + str(ffi_build / '.libs/libffi.a'))
    run('cmake', '--build', build, '-j4')
    library = output / 'apk-libs' / abi / 'libnicotine.so'
    library.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(build / 'libnicotine.so', library)
    run(toolchain / 'llvm-strip', '--strip-unneeded', library)
    return library


def manifest_file(app, settings, path, dependency_manifests=(), *, debuggable=True, target_sdk=35):
    # Android package names cannot contain legacy desktop identity hyphens.
    app = {**app, 'identifier': settings.get('package', app['identifier'])}
    attr = lambda **values: {f'{{{ANDROID}}}{key}': str(value) for key, value in values.items()}
    version_code = android_version_code({**app, 'android': settings})
    manifest = ET.Element('manifest', {'package': app['identifier'], **attr(
        versionCode=version_code, versionName=app['version'])})
    ET.SubElement(manifest, 'uses-sdk', attr(minSdkVersion=26, targetSdkVersion=target_sdk))
    permissions = list(dict.fromkeys(settings.get('permissions', [])))
    if app.get('update_catalog') is not False and 'android.permission.INTERNET' not in permissions:
        permissions.append('android.permission.INTERNET')
    for permission in permissions:
        ET.SubElement(manifest, 'uses-permission', attr(name=permission))
    updates = app.get('update_catalog') is not False
    if updates or settings.get('queries'):
        queries = ET.SubElement(manifest, 'queries')
        if updates:
            ET.SubElement(queries, 'package', attr(name='com.android.vending'))
        for action in settings.get('queries', []):
            intent = ET.SubElement(queries, 'intent')
            ET.SubElement(intent, 'action', attr(name=action))
    application = ET.SubElement(manifest, 'application', attr(label=app['title'], debuggable='true' if debuggable else 'false',
        allowBackup='false', usesCleartextTraffic='false', extractNativeLibs='true',
        theme='@android:style/Theme.Material.Light.NoActionBar', icon='@drawable/app_icon'))
    if settings.get('loopback_http') or settings.get('http_hosts'):
        application.set(f'{{{ANDROID}}}networkSecurityConfig', '@xml/network_security_config')
    activity = ET.SubElement(application, 'activity', attr(name=settings['activity'], exported='true',
        windowSoftInputMode='adjustResize'))
    intent = ET.SubElement(activity, 'intent-filter')
    ET.SubElement(intent, 'action', attr(name='android.intent.action.MAIN'))
    ET.SubElement(intent, 'category', attr(name='android.intent.category.LAUNCHER'))
    merge_dependency_manifests(manifest, dependency_manifests)
    if activity.get(f'{{{ANDROID}}}launchMode') is None:
        activity.set(f'{{{ANDROID}}}launchMode', 'singleTop')
    ET.ElementTree(manifest).write(path, encoding='utf-8', xml_declaration=True)


def merge_dependency_manifests(manifest, dependency_manifests):
    application = manifest.find('application')
    for dependency in dependency_manifests:
        source = ET.fromstring(Path(dependency).read_text().replace('${applicationId}', manifest.get('package')))
        sdk = source.find('uses-sdk')
        if sdk is not None and int(sdk.get(f'{{{ANDROID}}}minSdkVersion', '1')) > 26:
            raise ValueError('Android dependency requires a higher minimum SDK')
        def merge(parent, node):
            name = node.get(f'{{{ANDROID}}}name')
            match = next((child for child in parent if child.tag == node.tag and name and child.get(f'{{{ANDROID}}}name') == name), None)
            if match is None:
                if not any(ET.tostring(child) == ET.tostring(node) for child in parent):
                    parent.append(copy.deepcopy(node))
            else:
                for key, value in node.attrib.items():
                    if key in match.attrib and match.attrib[key] != value:
                        raise ValueError('Conflicting manifest attribute: ' + str(name))
                    match.set(key, value)
                for child in node: merge(match, child)
        for node in source:
            if node.tag == 'application':
                for key, value in node.attrib.items():
                    if key not in application.attrib: application.set(key, value)
                for child in node: merge(application, child)
            elif node.tag != 'uses-sdk': merge(manifest, node)


def android_artifacts(index, output, assets, abis):
    """Package declared external providers without adding app APIs to the engine."""
    recipes = {}
    for component in index.get('components', {}).values():
        for item in component.get('android_artifacts', []):
            name = item['name']
            if Path(name).name != name or name in ('', '.', '..'):
                raise ValueError('Invalid Android artifact name')
            if name in recipes and recipes[name] != item:
                raise ValueError('Conflicting Android artifact: ' + name)
            recipes[name] = item
    jars, libraries, manifests, resources, packages = [], {abi: [] for abi in abis}, [], [], []
    dependencies = output / 'dependencies'
    if dependencies.exists():
        shutil.rmtree(dependencies)
    for name, item in recipes.items():
        digest = item['sha256']
        if len(digest) != 64 or any(c not in '0123456789abcdef' for c in digest):
            raise ValueError('Invalid artifact SHA-256')
        cached = ROOT / '.cache/android/artifacts' / digest
        cached.parent.mkdir(parents=True, exist_ok=True)
        if not cached.is_file() or file_sha256(cached) != digest:
            if not item['url'].startswith('https://'):
                raise ValueError('Artifacts require HTTPS')
            with tempfile.TemporaryDirectory(dir=cached.parent) as staging:
                candidate = Path(staging) / 'download'
                with urlopen(item['url'], timeout=120) as response, candidate.open('wb') as output_file:
                    shutil.copyfileobj(response, output_file)
                if file_sha256(candidate) != digest:
                    raise ValueError('Artifact hash mismatch: ' + name)
                candidate.replace(cached)
        if item['kind'] == 'aar':
            destination = dependencies / name
            destination.mkdir(parents=True, exist_ok=True)
            with zipfile.ZipFile(cached) as archive:
                jar = destination / 'classes.jar'
                jar.write_bytes(archive.read('classes.jar'))
                jars.append(jar)
                for member in archive.namelist():
                    if member == 'AndroidManifest.xml' or member == 'R.txt' or member.startswith('res/'):
                        target = destination / member
                        if target.resolve().is_relative_to(destination.resolve()) and not member.endswith('/'):
                            target.parent.mkdir(parents=True, exist_ok=True)
                            target.write_bytes(archive.read(member))
                if (destination / 'AndroidManifest.xml').exists():
                    manifests.append(destination / 'AndroidManifest.xml')
                    packages.append(ET.parse(destination / 'AndroidManifest.xml').getroot().get('package'))
                if (destination / 'res').exists(): resources.append(destination / 'res')
                for abi in abis:
                    for member in archive.namelist():
                        if member.startswith('jni/' + abi + '/') and member.endswith('.so'):
                            library = destination / abi / Path(member).name
                            library.parent.mkdir(exist_ok=True)
                            library.write_bytes(archive.read(member))
                            libraries[abi].append(library)
        elif item['kind'] == 'jar':
            destination = dependencies / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(cached, destination)
            jars.append(destination)
        elif item['kind'] in ('asset', 'source'):
            destination = assets / ('dependency-source' if item['kind'] == 'source' else '') / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(cached, destination)
        else:
            raise ValueError('Unknown Android artifact kind')
    (assets / 'android-artifacts.json').write_text(json.dumps(list(recipes.values()), indent=2) + '\n')
    return jars, libraries, manifests, resources, packages


def build(args):
    release = getattr(args, 'release', False)
    if release and args.abis != ['arm64-v8a']:
        raise ValueError('Release APKs require exactly arm64-v8a; x86_64 is for local tests')
    sdk = args.sdk.resolve()
    ndk = sdk / 'ndk' / args.ndk
    tools = sdk / 'build-tools/35.0.0'
    target_sdk = getattr(args, 'target_sdk', 35)
    android_jar = sdk / f'platforms/android-{target_sdk}/android.jar'
    for required in [android_jar, ndk / 'build/cmake/android.toolchain.cmake',
                     *(tools / name for name in ('aapt2', 'd8', 'zipalign', 'apksigner')),
                     *(args.java / 'bin' / name for name in ('java', 'javac', 'keytool'))]:
        if not required.is_file():
            raise FileNotFoundError(f'Missing Android build dependency: {required}')
    app_dir = ROOT / 'apps' / args.app
    app = json.loads((app_dir / 'resource.json').read_text())
    settings = app['android']
    if not args.firebase_config and settings.get('firebase_config'):
        configuration = (app_dir / settings['firebase_config']).resolve()
        configuration.relative_to(app_dir.resolve())
        args.firebase_config = configuration
    args.catalog_url = args.catalog_url or settings.get('catalog_url')
    if args.catalog_url:
        url = urlparse(args.catalog_url)
        if url.scheme not in ('https', 'http') or not url.hostname or url.username:
            raise ValueError('Catalog must be an HTTPS or Tailscale HTTP URL')
        if url.scheme == 'http':
            address = ipaddress.ip_address(url.hostname)
            if not address.is_loopback and address not in ipaddress.ip_network('100.64.0.0/10'):
                raise ValueError('HTTP catalog must use a Tailscale IPv4 or loopback address')
            settings['http_hosts'] = [url.hostname]
    mode = 'release' if release else 'debug'
    delivery_root = getattr(args, 'delivery_root', None) or (release_dir(ROOT, 'android') if release else ROOT / 'build/android')
    delivery = delivery_root / args.app
    delivery.mkdir(parents=True, exist_ok=True)
    work_root = getattr(args, 'work_dir', None) or (release_dir(ROOT, 'android') / '.staging' if release else ROOT / '.cache/build/android')
    output = work_root / args.app
    output.mkdir(parents=True, exist_ok=True)
    # The engine is app-independent; share its build across all APKs.
    engine_output = getattr(args, 'runtime_cache', None) or ROOT / '.cache/build/android/runtime'
    if args.prebuilt:
        libraries = [engine_output / 'apk-libs' / abi / 'libnicotine.so' for abi in args.abis]
        scanner = args.scanner_runtime or ROOT / 'build/linux/nicotine'
        for path in [scanner, *libraries]:
            if not path.is_file():
                raise FileNotFoundError(f'Missing prebuilt Android packaging input: {path}')
    else:
        libraries = [compile_engine(sdk, ndk, args.ffi_source.resolve(), abi, engine_output) for abi in args.abis]
        # Build a current host scanner so its Android selector support matches source.
        scanner_build = ROOT / '.cache/build/android-scanner'
        run('cmake', '-S', ROOT, '-B', scanner_build, '-DCMAKE_BUILD_TYPE=Release')
        run('cmake', '--build', scanner_build, '-j4')
        scanner = scanner_build / 'nicotine'
    development = getattr(args, 'development_runtime', False)
    if development and release:
        raise ValueError('Development engines cannot be used in release APKs')
    for library in libraries:
        if development:
            require_development_runtime(library.read_bytes())
        else:
            require_release_runtime(library.read_bytes(), str(library))
    # The standard activity manifest cannot describe Relay Remote's service,
    # pairing flow or shell helper. Use its full packager for every channel.
    if args.app == 'relay-remote':
        command = [sys.executable, ROOT / 'tools/build_relay_remote.py',
                   '--sdk', sdk, '--target-sdk', target_sdk, '--abis', *args.abis,
                   '--scanner-runtime', scanner, '--runtime-cache', engine_output,
                   '--delivery-root', delivery_root]
        if release:
            command.extend(['--release', '--work-dir', output,
                            '--keystore', args.keystore.resolve(), '--key-alias', args.key_alias,
                            '--certificate-sha256', args.certificate_sha256,
                            '--store-pass-env', args.store_pass_env, '--key-pass-env', args.key_pass_env])
        environment = dict(os.environ, JAVA_HOME=str(args.java),
                           PATH=str(args.java / 'bin') + os.pathsep + os.environ['PATH'])
        run(*command, env=environment)
        return
    if release:
        key = args.keystore.resolve()
        if not key.is_file(): raise FileNotFoundError('Release keystore must already exist; no key generation')
        if not re.fullmatch(r'[a-f0-9]{64}', args.certificate_sha256):
            raise ValueError('Pin the existing published certificate SHA-256')
        for name in (args.store_pass_env, args.key_pass_env):
            if name not in os.environ: raise ValueError('Missing signing password environment variable: ' + name)
        signing = ['--ks-key-alias', args.key_alias, '--ks-pass', 'env:' + args.store_pass_env,
            '--key-pass', 'env:' + args.key_pass_env]
        certificate = subprocess.check_output([str(args.java / 'bin/keytool'), '-exportcert',
            '-keystore', str(key), '-alias', args.key_alias, '-storepass:env', args.store_pass_env])
        certificate_hash = hashlib.sha256(certificate).hexdigest()
        if certificate_hash != args.certificate_sha256:
            raise ValueError('Release key differs from the pinned published signing certificate; refusing rotation')
    else:
        key = ROOT / '.cache/android/debug.keystore'
        key.parent.mkdir(parents=True, exist_ok=True)
        if not key.exists():
            run(args.java / 'bin/keytool', '-genkeypair', '-keystore', key, '-storepass', 'android',
                '-keypass', 'android', '-alias', 'androiddebugkey', '-keyalg', 'RSA', '-keysize', '2048',
                '-validity', '10000', '-dname', 'CN=Nicotine Android Debug')
        signing = ['--ks-pass', 'pass:android', '--key-pass', 'pass:android']
        certificate_hash = None
    payload, index = bundle_sources(app_dir / 'app.js', scanner, 'android')
    component_manifests = [ROOT / Path(path).parent / name
                           for path, component in index['components'].items()
                           for name in component.get('android_manifests', [])]
    icon = app_dir / app.get('icon', 'icon.png')
    if not icon.is_file():
        icon = ROOT / 'js/nicotine/assets/nicotine.png'
    receipt = PackageReceipt(delivery,
        [*libraries, *component_manifests, icon, app_dir / 'resource.json', Path(__file__), ROOT / 'tools/package.py',
         ROOT / 'tools/app_identity.py', ROOT / 'tools/records.py', ROOT / 'tools/bundle_signing.py',
         ROOT / 'tools/package_receipt.py', ROOT / 'tools/java_dependencies.py', ROOT / 'js/bootstrap.js', ROOT / 'src/bundle-public.pem',
         ROOT / 'src/jni.c', ROOT / 'src/jni_worker.c', ROOT / 'src/jni.h', ROOT / 'src/java/org/nicotine/runtime/Bridge.java',
         android_jar, tools, args.java / 'release', key,
         *([args.firebase_config] if args.firebase_config else [])],
        {'payload': hashlib.sha256(payload).hexdigest(), 'index': index,
         'mode': mode, 'certificate_sha256': certificate_hash, 'abis': args.abis, 'catalog': args.catalog_url, 'settings': settings, 'ndk': args.ndk},
        [delivery / f'{args.app}-{abi}-{mode}.apk' for abi in args.abis] +
        [delivery / f'{abi}-BUILDINFO.json' for abi in args.abis])
    if receipt.current():
        print(f'Unchanged: {delivery}')
        return
    assets = output / 'assets'
    if assets.exists():
        shutil.rmtree(assets)
    assets.mkdir(exist_ok=True)
    dependency_jars, dependency_libraries, dependency_manifests, dependency_resources, dependency_packages = android_artifacts(index, output, assets, args.abis)
    if args.firebase_config:
        config = json.loads(args.firebase_config.read_text())
        clients = [client for client in config['client'] if client['client_info']['android_client_info']['package_name'] == platform_identifier(app, 'android')]
        if len(clients) != 1: raise ValueError('Firebase configuration must match the APK package')
        selected = clients[0]
        public = dict(project_id=config['project_info']['project_id'], sender_id=config['project_info']['project_number'],
            application_id=selected['client_info']['mobilesdk_app_id'], api_key=selected['api_key'][0]['current_key'])
        (assets / 'firebase-config.json').write_text(json.dumps(public))
    (assets / 'catalog-url.txt').write_text(args.catalog_url or '')
    bundle = assets / 'app.nic'
    write_bundle(b'Nicotine Android source bundle\n', payload, index, bundle, 'android')
    java_sources = [ROOT / 'src/java/org/nicotine/runtime/Bridge.java']
    # Sources include literal JNI dependencies discovered by the bundler and
    # explicitly declared roots needed by reflection or Android's lifecycle.
    java_sources += [ROOT / name for name in index['files'] if name.endswith('.java')]
    classes = output / 'classes'
    dex = output / 'dex'
    for directory in (classes, dex):
        if directory.exists():
            shutil.rmtree(directory)
    classes.mkdir(exist_ok=True)
    dex.mkdir(exist_ok=True)
    manifest = output / 'AndroidManifest.xml'
    manifest_file(app, settings, manifest, [*component_manifests, *dependency_manifests],
                  debuggable=not release, target_sdk=target_sdk)
    resources_dir = output / 'res'
    if resources_dir.exists():
        shutil.rmtree(resources_dir)
    drawable = resources_dir / 'drawable'
    drawable.mkdir(parents=True)
    shutil.copy2(icon, drawable / 'app_icon.png')
    if settings.get('loopback_http') or settings.get('http_hosts'):
        xml = resources_dir / 'xml'
        xml.mkdir(parents=True, exist_ok=True)
        network = ET.Element('network-security-config')
        ET.SubElement(network, 'base-config', cleartextTrafficPermitted='false')
        domain = ET.SubElement(network, 'domain-config', cleartextTrafficPermitted='true')
        hosts = settings.get('http_hosts', []) + (['localhost', '127.0.0.1'] if settings.get('loopback_http') else [])
        for host in hosts:
            ET.SubElement(domain, 'domain').text = host
        ET.ElementTree(network).write(xml / 'network_security_config.xml', encoding='utf-8')
    compiled = output / 'resources.zip'
    run(tools / 'aapt2', 'compile', '--dir', resources_dir, '-o', compiled)
    resources = []
    for number, folder in enumerate(dependency_resources):
        dependency_zip = output / ('resources-dependency-' + str(number) + '.zip')
        run(tools / 'aapt2', 'compile', '--dir', folder, '-o', dependency_zip)
        resources += ['-R', dependency_zip]
    resources += ['-R', compiled]
    generated = output / 'generated'
    if generated.exists(): shutil.rmtree(generated)
    generated.mkdir()
    linked = output / 'resources.apk'
    extra_packages = sorted(set(package for package in dependency_packages if package))
    extras = ['--extra-packages', ':'.join(extra_packages)] if extra_packages else []
    run(tools / 'aapt2', 'link', '--auto-add-overlay', '-I', android_jar, '--manifest', manifest,
        '-A', assets, '--java', generated, '-o', linked, *extras, *resources)
    # The standard host resolves resources through Android. Exclude unused
    # package-specific R classes so its DEX is identical across applications.
    host = ROOT / 'js/nicotine/android/java/org/nicotine/android'
    host_sources = {host / name for name in ('HostActivity.java', 'CanvasView.java', 'PageBridge.java', 'PageClient.java')}
    if dependency_jars or set(java_sources[1:]) != host_sources:
        java_sources += sorted(generated.rglob('*.java'))
    run(args.java / 'bin/javac', '-source', '8', '-target', '8', '-bootclasspath', str(android_jar) + os.pathsep + str(tools / 'core-lambda-stubs.jar'),
        '-classpath', os.pathsep.join(str(jar) for jar in dependency_jars) or str(classes),
        '-d', classes, *java_sources)
    validate_classes(
        [ROOT / name for name, item in index['files'].items() if item.get('kind') != 'asset' and name.endswith(('.js', '.mjs'))],
        {ROOT / name: metadata for name, metadata in index['components'].items()},
        classes, [android_jar, *dependency_jars])
    environment = dict(os.environ, JAVA_HOME=str(args.java))
    run(tools / 'd8', '--lib', android_jar, '--min-api', '26', '--output', dex,
        *sorted(classes.rglob('*.class')), *dependency_jars, env=environment)
    for library in libraries:
        abi = library.parent.name
        unsigned = output / (abi + '-unsigned.apk')
        shutil.copyfile(linked, unsigned)
        with zipfile.ZipFile(unsigned, 'a') as archive:
            for dex_file in sorted(dex.glob('classes*.dex')):
                archive.write(dex_file, dex_file.name, compress_type=zipfile.ZIP_DEFLATED)
            archive.write(library, 'lib/' + abi + '/libnicotine.so', compress_type=zipfile.ZIP_DEFLATED)
            for dependency in dependency_libraries[abi]:
                archive.write(dependency, 'lib/' + abi + '/' + dependency.name, compress_type=zipfile.ZIP_DEFLATED)
            for source in ['src/jni.c', 'src/jni_worker.c', 'src/jni.h', 'src/java/org/nicotine/runtime/Bridge.java']:
                archive.write(ROOT / source, 'assets/runtime-source/' + source, compress_type=zipfile.ZIP_DEFLATED)
        aligned = output / (abi + '-aligned.apk')
        run(tools / 'zipalign', '-f', '-P', '16', '4', unsigned, aligned)
        apk = delivery / (args.app + '-' + abi + '-' + mode + '.apk')
        # Verify on the destination filesystem so publication is one atomic rename.
        with tempfile.TemporaryDirectory(dir=delivery, prefix='.apk-') as stage:
            candidate = Path(stage) / apk.name
            run(tools / 'apksigner', 'sign', '--ks', key, *signing,
                '--out', candidate, aligned, env=environment)
            verified = subprocess.check_output([str(tools / 'apksigner'), 'verify', '--verbose',
                '--print-certs', str(candidate)], env=environment, text=True)
            signers = re.findall(r'^Signer #\d+ certificate SHA-256 digest: ([a-f0-9]{64})$', verified, re.M)
            if not signers or (release and signers != [certificate_hash]):
                raise ValueError('Signed APK certificate does not match pinned lineage')
            candidate.replace(apk)
        apk.with_suffix('.apk.idsig').unlink(missing_ok=True)
        unsigned.unlink()
        aligned.unlink()
        details = dict(app=args.app, version=app['version'], abi=abi,
                       apk=str(apk), bytes=apk.stat().st_size, sha256=hashlib.sha256(apk.read_bytes()).hexdigest(),
                       source_sha256=hashlib.sha256(bundle.read_bytes()).hexdigest(),
                       ndk=args.ndk, min_sdk=26, target_sdk=target_sdk, debug=not release, signing_mode=mode, signer_certificate_sha256=signers[0])
        (delivery / (abi + '-BUILDINFO.json')).write_text(json.dumps(details, indent=2) + '\n')
        print(json.dumps(details, indent=2))

    linked.unlink()
    receipt.save()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--app', default='checklist')
    parser.add_argument('--prebuilt', action='store_true', help='Reuse cached native engines without compiling them')
    parser.add_argument('--scanner-runtime', type=Path, help='Existing host scanner for --prebuilt')
    parser.add_argument('--delivery-root', type=Path, help='Directory for per-app APKs and build receipts')
    parser.add_argument('--work-dir', type=Path, help='Directory for intermediate app build files')
    parser.add_argument('--runtime-cache', type=Path, help='Directory containing prebuilt apk-libs when using --prebuilt')
    parser.add_argument('--catalog-url', help='Default bundle catalog URL for the Android launcher')
    parser.add_argument('--firebase-config', type=Path, help='Public google-services.json for this APK package')
    parser.add_argument('--abis', nargs='+', choices=['arm64-v8a', 'x86_64'], default=['arm64-v8a'])
    parser.add_argument('--sdk', type=Path, default=Path.home() / '.local/share/android-sdk')
    parser.add_argument('--target-sdk', type=int, default=35, help='Use 36 or newer for Google Play submissions')
    parser.add_argument('--ndk', default='28.2.13676358')
    parser.add_argument('--ffi-source', type=Path, default=ROOT / '.cache/libffi/src')
    parser.add_argument('--java', type=Path, default=Path(shutil.which('javac') or '/usr/bin/javac').resolve().parent.parent)
    build(parser.parse_args())
    print('Local APK build complete. ')
