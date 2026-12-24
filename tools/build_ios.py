#!/usr/bin/env python3
"""Prepare an app's iPhone source bundle anywhere; compile/sign using Xcode on Mac.

No network downloads or signing credentials are embedded. libffi source must
already be available, as with the Android builder. Its Apple ARM trampoline
configuration is mandatory on device; no JIT entitlement is requested.
"""
from runtime_policy import require_release_runtime

if __package__:
    from .build_paths import release_dir
else:
    from build_paths import release_dir
import argparse
from app_identity import platform_identifier
import datetime
import fnmatch
import hashlib
import json
import os
from pathlib import Path
import platform
import plistlib
import re
import shutil
from publish import directory as publish_directory
import subprocess
import sys

from package import bundle_sources, write_bundle, unpack, unpack_bytes, verify_checkout_sources
from bundle_signing import verify_bundle
from apple_archive import ios_archive
from build_ios_native import composition, compile_frameworks, framework_binaries
from ios_build_metadata import build_metadata
import macos_file_signing

ROOT = Path(__file__).resolve().parents[1]


def run(*arguments, cwd=ROOT, env=None):
    command = [str(value) for value in arguments]
    print('+', ' '.join(command), flush=True)
    subprocess.run(command, cwd=cwd, env=env, check=True)


def settings(slug):
    app = json.loads((ROOT / "apps" / slug / "resource.json").read_text())
    return dict(target="Nicotine" + slug.title(), display_name=app["title"]) | app.get("ios", {})


def prepare(output, scanner, slug="aim", companion=None, store_name=None):
    app_dir = ROOT / "apps" / slug
    configuration = settings(slug)
    if store_name:
        configuration['display_name'] = store_name
    resources = output / 'resources'
    resources.mkdir(parents=True, exist_ok=True)
    bundle = resources / 'app.nic'
    app = json.loads((app_dir / 'resource.json').read_text())
    if companion:
        signed = companion.read_bytes()
        if not verify_bundle(signed):
            raise ValueError('Invalid iOS companion signature')
        _, payload, index = unpack_bytes(signed)
        metadata = index.get('components', {}).get(f'apps/{slug}/resource.json')
        if index.get('platform') != 'ios' or index.get('kind') != 'source' or metadata != app:
            raise ValueError('iOS companion metadata differs from the selected app')
        verify_checkout_sources(ROOT, payload, index, companion)
        bundle.write_bytes(signed)
    else:
        payload, index = bundle_sources(app_dir / 'app.js', scanner, 'ios')
        write_bundle(b'#!/usr/bin/env nicotine\n', payload, index, bundle, 'ios', source_only=True)
    composed = composition(ROOT, index)
    native = composed['providers']
    for item in native:
        for path in item['sources']:
            if str(path.relative_to(ROOT)) not in index['files']:
                raise ValueError('Native adapter source must be included as a reviewed component asset: ' + str(path))
    parts = app['version'].split('.')
    info = dict(CFBundleIdentifier=platform_identifier(app, 'ios'), CFBundleName=configuration['display_name'],
                CFBundleDisplayName=configuration['display_name'], CFBundleExecutable='NicotineIOS',
                CFBundlePackageType='APPL', CFBundleInfoDictionaryVersion='6.0',
                CFBundleShortVersionString='.'.join(parts[:3]), CFBundleVersion=parts[-1],
                LSRequiresIPhoneOS=True, MinimumOSVersion=composed['minimum_version'],
                UILaunchScreen={}, UIApplicationSceneManifest=dict(UIApplicationSupportsMultipleScenes=False,
                    UISceneConfigurations={'UIWindowSceneSessionRoleApplication': [dict(
                        UISceneConfigurationName='Nicotine',
                        UISceneDelegateClassName='NicotineIOSSceneDelegate')]}),
                UISupportedInterfaceOrientations=['UIInterfaceOrientationPortrait',
                    'UIInterfaceOrientationLandscapeLeft', 'UIInterfaceOrientationLandscapeRight'])
    if 2 in configuration.get('device_families', [1]):
        info['UISupportedInterfaceOrientations~ipad'] = info['UISupportedInterfaceOrientations'] + ['UIInterfaceOrientationPortraitUpsideDown']
    info.update(app.get('plist', {}))
    info.update(composed['plist'])
    (resources / 'Info.plist').write_bytes(plistlib.dumps(info))
    # Build-time image resizing only. The reviewed source artwork remains in
    # the source bundle; the app uses a normal Apple asset catalog, not generated UI code.
    from PIL import Image
    catalog = resources / 'Assets.xcassets'
    icons = catalog / 'AppIcon.appiconset'
    icons.mkdir(parents=True, exist_ok=True)
    image = Image.open(app_dir / 'icon.png').convert('RGBA')
    entries = []
    sizes = [(20, [2, 3], 'iphone'), (29, [2, 3], 'iphone'),
             (40, [2, 3], 'iphone'), (60, [2, 3], 'iphone'),
             (1024, [1], 'ios-marketing')]
    if 2 in configuration.get('device_families', [1]):
        sizes += [(20, [1, 2], 'ipad'), (29, [1, 2], 'ipad'),
                  (40, [1, 2], 'ipad'), (76, [1, 2], 'ipad'), (83.5, [2], 'ipad')]
    rendered = set()
    for size, scales, idiom in sizes:
        for scale in scales:
            pixels = round(size * scale)
            path = icons / f'icon-{pixels}.png'
            if path not in rendered:
                resized = image.resize((pixels, pixels), Image.Resampling.LANCZOS)
                opaque = Image.new('RGB', (pixels, pixels), configuration.get('icon_background', '#ffc72c'))
                opaque.paste(resized, mask=resized.getchannel('A'))
                opaque.save(path)
                rendered.add(path)
            entries.append(dict(idiom=idiom, size=f'{size}x{size}', scale=f'{scale}x', filename=path.name))
    for obsolete in set(icons.glob('icon-*.png')) - rendered:
        obsolete.unlink()
    (icons / 'Contents.json').write_text(json.dumps(dict(images=entries, info=dict(version=1, author='nicotine')), indent=2)+'\n')
    (catalog / 'Contents.json').write_text(json.dumps(dict(info=dict(version=1, author='nicotine')))+'\n')
    review = dict(app=slug, version=app['version'], platform='ios',
                  bundle_sha256=hashlib.sha256(bundle.read_bytes()).hexdigest(),
                  bytes=bundle.stat().st_size, compiled=False,
                  native_sources={str(path.relative_to(ROOT)): hashlib.sha256(path.read_bytes()).hexdigest()
                                  for path in sorted((ROOT / 'js/nicotine/ios').glob('*')) if path.is_file()})
    review['native_sources'].update({str(path.relative_to(ROOT)): hashlib.sha256(path.read_bytes()).hexdigest()
                                    for item in native for path in item['sources']})
    (output / 'prepared.json').write_text(json.dumps(review, indent=2)+'\n')
    print(f'Prepared {bundle} ({bundle.stat().st_size} bytes); SHA-256 {review["bundle_sha256"]}')
    return resources


def compile_ffi(source, output, sdk, arch):
    if not (source / 'configure').is_file():
        raise ValueError('Pass --ffi-source with an unpacked libffi release containing configure')
    sdk_path = subprocess.check_output(['xcrun', '--sdk', sdk, '--show-sdk-path'], text=True).strip()
    clang = subprocess.check_output(['xcrun', '--sdk', sdk, '--find', 'clang'], text=True).strip()
    minimum = '-mios-simulator-version-min=16.0' if sdk == 'iphonesimulator' else '-miphoneos-version-min=16.0'
    # configure tokenizes CFLAGS on spaces, so literal shell quotes become part
    # of the SDK path and make clang look for a nonexistent sysroot.
    flags = f'-arch {arch} -isysroot {sdk_path} {minimum} -O2 -fPIC'
    environment = dict(os.environ, CC=clang, CFLAGS=flags, LDFLAGS=flags)
    build = output / f'{sdk}-{arch}' / 'ffi'
    build.mkdir(parents=True, exist_ok=True)
    if not (build / 'Makefile').exists():
        triple = 'aarch64-apple-darwin' if arch == 'arm64' else 'x86_64-apple-darwin'
        run(source / 'configure', '--host=' + triple, '--disable-shared', '--enable-static',
            '--disable-docs', '--with-pic', cwd=build, env=environment)
    if arch == 'arm64' and '#define FFI_EXEC_TRAMPOLINE_TABLE 1' not in (build / 'fficonfig.h').read_text():
        raise ValueError('This libffi configuration lacks Apple static callback trampolines')
    run('make', '-j4', cwd=build, env=environment)
    return build


def signing_selection(identifier, args):
    """Choose a valid profile and an installed private-key identity it authorizes."""
    if not args.team:
        if args.sign_identity or args.provision_profile or args.distribution:
            raise ValueError('Provisioned signing requires --team')
        return None
    file_identity = macos_file_signing.file_distribution_identity() if args.distribution in ('app-store', 'ad-hoc') else None
    if file_identity:
        matches = [file_identity]
    else:
        identities = subprocess.check_output(['security', 'find-identity', '-v', '-p', 'codesigning'], text=True)
        matches = re.findall(r'\b([0-9A-F]{40}) "([^"]+)"', identities)
    profiles = [args.provision_profile] if args.provision_profile else [
        path for folder in [Path.home() / 'Library/MobileDevice/Provisioning Profiles',
                            Path.home() / 'Library/Developer/Xcode/UserData/Provisioning Profiles']
        for path in sorted(folder.glob('*.mobileprovision'))]
    for path in profiles:
        profile = plistlib.loads(subprocess.check_output(['security', 'cms', '-D', '-i', str(path)]))
        entitlements = profile.get('Entitlements', {})
        pattern = entitlements.get('application-identifier', '').partition('.')[2]
        if (args.team not in profile.get('TeamIdentifier', [])
                or 'iOS' not in profile.get('Platform', [])
                or not fnmatch.fnmatchcase(identifier, pattern)
                or profile['ExpirationDate'] <= datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)):
            continue
        if profile.get('ProvisionsAllDevices'):
            distribution = 'enterprise'
        elif profile.get('ProvisionedDevices'):
            distribution = 'development' if entitlements.get('get-task-allow') else 'ad-hoc'
        else:
            distribution = 'app-store'
        if args.distribution and distribution != args.distribution:
            continue
        certificates = {hashlib.sha1(cert).hexdigest().upper()
                        for cert in profile.get('DeveloperCertificates', [])}
        for digest, name in matches:
            if digest not in certificates:
                continue
            if args.sign_identity and args.sign_identity not in (digest, name):
                continue
            return dict(path=path, profile=profile, identity=digest, distribution=distribution,
                        file_signing=bool(file_identity))
    requested = args.distribution or 'iOS'
    raise ValueError(f'No valid {requested} provisioning profile with a matching signing identity '
                     f'for {identifier} / team {args.team}; provide the profile and its matching certificate/private key')


def sign(application, info, selection):
    identity = selection['identity'] if selection else '-'
    def sign_code(path, entitlements=None):
        if selection and selection.get('file_signing'):
            run(*macos_file_signing.command('ios_distribution', path, entitlements))
        else:
            options = ['--entitlements', entitlements] if entitlements else []
            run('codesign', '--force', '--sign', identity, *options, path)

    for binary in framework_binaries(application).values():
        sign_code(binary.parent)
        run('codesign', '--verify', '--strict', binary.parent)
    if selection is None:
        run('codesign', '--force', '--sign', '-', application)
        return
    profile = selection['profile']
    shutil.copy2(selection['path'], application / 'embedded.mobileprovision')
    entitlements = dict(profile['Entitlements'])
    identifier = info['CFBundleIdentifier']
    entitlements['application-identifier'] = profile['ApplicationIdentifierPrefix'][0] + '.' + identifier
    if 'keychain-access-groups' in entitlements:
        entitlements['keychain-access-groups'] = [group.replace('*', identifier)
                                               for group in entitlements['keychain-access-groups']]
    document = application.parent / 'entitlements.plist'
    document.write_bytes(plistlib.dumps(entitlements))
    sign_code(application, document)
    run('codesign', '--verify', '--strict', application)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--app', default='aim', help='App declaring iOS support in resource.json')
    parser.add_argument('--prepare-only', action='store_true')
    parser.add_argument('--local', action='store_true', help='Build local candidates without publication')
    parser.add_argument('--scanner', type=Path, default=ROOT / '.cache/build/ios-scanner/nicotine')
    parser.add_argument('--output', type=Path)
    parser.add_argument('--ffi-source', type=Path, default=ROOT / '.cache/libffi/src')
    parser.add_argument('--sdk', choices=['iphoneos', 'iphonesimulator'], default='iphonesimulator')
    parser.add_argument('--arch', choices=['arm64', 'x86_64'], default='arm64')
    parser.add_argument('--runtime', type=Path, help='Reuse a previously built generic NicotineIOS executable')
    parser.add_argument('--store-name', help='Registered name for App Store signing')
    parser.add_argument('--companion', type=Path, help='Use a verified pre-signed iOS source bundle without a private key')
    parser.add_argument('--team', help='Apple development team ID for a signed device build')
    parser.add_argument('--sign-identity', help='Installed signing identity name or SHA-1; must be in the profile')
    parser.add_argument('--provision-profile', type=Path, help='Provisioning profile; otherwise selected from installed profiles')
    parser.add_argument('--distribution', choices=['development', 'ad-hoc', 'app-store'],
                        help='Require this provisioning type; ad-hoc means distribution to registered devices')
    parser.add_argument('--check-signing', action='store_true',
                        help='Check device signing prerequisites without preparing or building an app')
    args = parser.parse_args()
    args.output = args.output or ROOT / 'build/ios'
    if not args.prepare_only and platform.system() != 'Darwin':
        parser.error('Xcode on macOS is required to compile; use --prepare-only here')
    if args.sdk == 'iphoneos' and args.arch != 'arm64':
        parser.error('iPhone device builds require arm64')
    if (args.distribution or args.check_signing) and (not args.team or args.sdk != 'iphoneos'):
        parser.error('--distribution and --check-signing require --team and --sdk iphoneos')
    app_dir = ROOT / 'apps' / args.app
    manifest = json.loads((app_dir / 'resource.json').read_text())
    if 'ios' not in manifest.get('platforms', []):
        parser.error('The selected app does not declare iOS support')
    selection = signing_selection(platform_identifier(manifest, 'ios'), args) if not args.prepare_only or args.check_signing else None
    if args.check_signing:
        print(f"Signing ready: {platform_identifier(manifest, 'ios')}, {selection['distribution']}, "
              f"profile {selection['profile']['UUID']}, identity {selection['identity']}")
        return
    configuration = settings(args.app)
    output = args.output.resolve()
    workspace = ROOT / '.cache/build/ios'
    if args.app != 'aim':
        workspace = workspace / args.app
        output = output / args.app
    if args.store_name and args.distribution != 'app-store':
        parser.error('--store-name requires App Store distribution')
    resources = prepare(workspace, args.scanner.resolve(), args.app, args.companion, args.store_name)
    _, _, bundle_index = unpack(resources / 'app.nic')
    composed = composition(ROOT, bundle_index)
    if args.prepare_only:
        return
    shared = ROOT / '.cache/build/ios/runtime'
    build = shared / f'{args.sdk}-{args.arch}' / 'engine'
    if args.runtime:
        binary = args.runtime.resolve()
    else:
        ffi = compile_ffi(args.ffi_source.resolve(), shared, args.sdk, args.arch)
        run('cmake', '-S', ROOT / 'js/nicotine/ios', '-B', build, '-G', 'Xcode',
            '-DNICOTINE_DEVELOPMENT=OFF', '-DCMAKE_SYSTEM_NAME=iOS', '-DCMAKE_OSX_SYSROOT=' + args.sdk,
            '-DCMAKE_OSX_ARCHITECTURES=' + args.arch, '-DCMAKE_OSX_DEPLOYMENT_TARGET=16.0',
            '-DFFI_INCLUDE_DIR=' + str(ffi / 'include'), '-DFFI_LIBRARY=' + str(ffi / '.libs/libffi.a'))
        run('cmake', '--build', build, '--config', 'Release', '--target', 'NicotineIOS')
        binary = build / ('Release-' + args.sdk) / 'NicotineIOS'
    if not binary.is_file():
        raise ValueError(f'Missing shared executable: {binary}')
    require_release_runtime(binary.read_bytes(), str(binary))
    toolchain = build_metadata(args.sdk, binary)
    application = workspace / f'{args.sdk}-{args.arch}' / (configuration['target'] + '.app')
    from package_receipt import PackageReceipt
    destination = output / f'{args.sdk}-{args.arch}' / application.name
    output_receipt = output / f'built-{args.sdk}-{args.arch}.json'
    outputs = [destination, output_receipt]
    if args.sdk == 'iphoneos':
        archive_folder = output / args.app if args.app == 'aim' else output
        outputs += [archive_folder / f"{args.app}-{manifest['version']}.ipa", archive_folder / 'BUILDINFO.json']
    receipt = PackageReceipt(destination,
        [binary, resources, Path(__file__), ROOT / 'tools/package_receipt.py',
         ROOT / 'tools/build_ios_native.py',
         ROOT / 'tools/ios_build_metadata.py',
         *[path for item in composed['providers'] for path in item['sources']],
         *([selection['path']] if selection else [])],
        {'sdk': args.sdk, 'arch': args.arch, 'team': args.team, 'toolchain': toolchain,
         'sign': selection['identity'] if selection else '-',
         'distribution': selection['distribution'] if selection else 'unprovisioned'}, outputs)
    if receipt.current():
        print(f'Unchanged: {destination}')
        return True
    if application.exists():
        shutil.rmtree(application)
    application.mkdir(parents=True)
    shutil.copy2(binary, application / 'NicotineIOS')
    shutil.copy2(resources / 'app.nic', application / 'app.nic')
    info = plistlib.loads((resources / 'Info.plist').read_bytes())
    info['UIDeviceFamily'] = configuration.get('device_families', [1])
    info['CFBundleSupportedPlatforms'] = ['iPhoneOS' if args.sdk == 'iphoneos' else 'iPhoneSimulator']
    info['DTPlatformName'] = args.sdk
    info.update(toolchain)
    if args.sdk == 'iphoneos':
        capabilities = info.setdefault('UIRequiredDeviceCapabilities', [])
        if isinstance(capabilities, dict):
            capabilities['arm64'] = True
        elif 'arm64' not in capabilities:
            capabilities.append('arm64')
    partial = application.parent / 'asset-info.plist'
    run('xcrun', '--sdk', args.sdk, 'actool', resources / 'Assets.xcassets',
        '--compile', application, '--platform', args.sdk, '--minimum-deployment-target',
        info['MinimumOSVersion'], '--app-icon', 'AppIcon',
        '--output-partial-info-plist', partial,
        *sum((['--target-device', 'iphone' if family == 1 else 'ipad']
              for family in info['UIDeviceFamily']), []))
    info.update(plistlib.loads(partial.read_bytes()))
    (application / 'Info.plist').write_bytes(plistlib.dumps(info))
    compile_frameworks(application, app_dir, configuration, args.sdk, args.arch, platform_identifier(manifest, 'ios'),
                       composed)
    sign(application, info, selection)
    destination = output / f'{args.sdk}-{args.arch}' / application.name
    destination.parent.mkdir(parents=True, exist_ok=True)
    publish_directory(application, destination)
    application = destination
    (output / f'built-{args.sdk}-{args.arch}.json').write_text(json.dumps(dict(
        app=str(application), sdk=args.sdk, arch=args.arch,
        executable_sha256=hashlib.sha256((application / 'NicotineIOS').read_bytes()).hexdigest(),
        bundle_sha256=hashlib.sha256((resources / 'app.nic').read_bytes()).hexdigest(),
        native_frameworks={path: hashlib.sha256(binary.read_bytes()).hexdigest()
                           for path, binary in framework_binaries(application).items()},
        distribution=selection['distribution'] if selection else 'unprovisioned',
        profile_uuid=selection['profile']['UUID'] if selection else None,
        device_tested=False), indent=2)+'\n')
    print(f'Built {application}; install/run it with Xcode or xcrun simctl.')
    if args.sdk == 'iphoneos':
        signing = (selection['distribution'] + '; physical installation unverified' if selection
                   else 'local signature only; provisioning required for installation')
        print(ios_archive(application, archive_folder,
                          args.app, manifest['version'], signing))
    if args.app == 'aim':
        # The cross-host preview packager uses an app-named directory. Native
        # AIM builds retain the established root path used by simulator tools.
        # Remove the superseded preview only after publishing the native build.
        preview = output / 'aim' / f'{args.sdk}-{args.arch}'
        if preview.is_dir():
            shutil.rmtree(preview)
    receipt.save()
    return True


if __name__ == '__main__':
    main()
