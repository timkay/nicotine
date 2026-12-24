"""Read genuine Xcode/SDK metadata for manually assembled iOS app bundles."""
from pathlib import Path
import plistlib
import re
import subprocess


def output(*command):
    return subprocess.check_output(command, text=True).strip()


def build_metadata(sdk, binary):
    sdk_path = Path(output('xcrun', '--sdk', sdk, '--show-sdk-path'))
    sdk_settings = plistlib.loads((sdk_path / 'SDKSettings.plist').read_bytes())
    version = sdk_settings['Version']
    # A reused engine must actually target this SDK. Do not label an old engine
    # with a newer SDK merely to satisfy App Store validation.
    load_commands = output('xcrun', 'vtool', '-show-build', str(binary))
    builds = re.findall(r'^\s+sdk\s+(\S+)', load_commands, re.M)
    platforms = re.findall(r'^\s+platform\s+(\S+)', load_commands, re.M)
    expected_platform = {'iphoneos': 'IOS', 'iphonesimulator': 'IOSSIMULATOR'}[sdk]
    if not platforms or len(platforms) != len(builds) or any(p != expected_platform for p in platforms):
        raise ValueError('Reused iOS engine platform differs from the selected SDK: ' + sdk)
    if not builds or any(tuple(map(int, item.split('.'))) != tuple(map(int, version.split('.')))
                         for item in builds):
        raise ValueError('Reused iOS engine SDK differs from the selected SDK')
    # xcode-select resolves DEVELOPER_DIR, including an .app path, like xcrun.
    developer = Path(output('xcode-select', '-p'))
    xcode = plistlib.loads((developer.parent / 'version.plist').read_bytes())
    numbers = list(map(int, xcode['CFBundleShortVersionString'].split('.')))
    major, minor, patch = (numbers + [0, 0])[:3]
    sdk_build = output('xcrun', '--sdk', sdk, '--show-sdk-build-version')
    return dict(DTCompiler=sdk_settings['DefaultProperties']['DEFAULT_COMPILER'],
                DTPlatformName=sdk, DTPlatformVersion=version, DTPlatformBuild=sdk_build,
                DTSDKBuild=sdk_build, DTSDKName=sdk_settings['CanonicalName'],
                DTXcode=f'{major:02d}{minor}{patch}', DTXcodeBuild=xcode['ProductBuildVersion'],
                BuildMachineOSBuild=output('sw_vers', '-buildVersion'))
