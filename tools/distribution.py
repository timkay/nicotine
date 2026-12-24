"""Versioned download archives; executable names inside remain stable."""
import gzip
import re
import shutil
import uuid
import zlib
import tarfile
import zipfile
from pathlib import Path


def version_key(version):
    return tuple(int(part) for part in version.split('.'))


def remove_older_versions(directory, prefix, version, suffix):
    current = version_key(version)
    for path in directory.glob(f'{prefix}*{suffix}'):
        number = path.name[len(prefix):-len(suffix)]
        if re.fullmatch(r'[0-9]+(?:\.[0-9]+)*', number) and version_key(number) < current and path.is_file():
            path.unlink(missing_ok=True)


def member_mode(name, executable_name):
    return 0o755 if name == executable_name else 0o644


def same_contents(member, path):
    with member, path.open('rb') as source:
        while True:
            chunk = member.read(256 * 1024)
            if chunk != source.read(len(chunk)):
                return False
            if not chunk:
                return not source.read(1)


def archive_matches(destination, files, platform):
    """Retain an archive byte-for-byte when its actual members are unchanged."""
    expected = dict(files)
    try:
        if platform in ('windows', 'macos'):
            with zipfile.ZipFile(destination) as archive:
                if archive.namelist() != list(expected): return False
                return all(archive.getinfo(name).create_system == 3
                           and archive.getinfo(name).external_attr >> 16 == (0o100000 | member_mode(name, files[0][0]))
                           and archive.getinfo(name).file_size == path.stat().st_size
                           and same_contents(archive.open(name), path)
                           for name, path in expected.items())
        with tarfile.open(destination, 'r:gz') as archive:
            if archive.getnames() != list(expected): return False
            return all(archive.getmember(name).isfile()
                       and archive.getmember(name).mode == member_mode(name, files[0][0])
                       and archive.getmember(name).size == path.stat().st_size
                       and same_contents(archive.extractfile(name), path)
                       for name, path in expected.items())
    except (OSError, EOFError, zlib.error, ValueError, KeyError, tarfile.TarError, zipfile.BadZipFile):
        return False


def archive(executable, version, platform, support=(), external=()):
    version_key(version)  # Validate before using the version in a destination path.
    executable = Path(executable)
    suffix = '.zip' if platform in ('windows', 'macos') else '.tgz'
    basename = executable.stem if platform == 'windows' and executable.suffix.lower() == '.exe' else executable.name
    destination = executable.with_name(f'{basename}-{version}{suffix}')
    files = [(executable.name, executable)]
    for name in support:
        if Path(name).name != name:
            raise ValueError(f'Invalid support filename: {name}')
        files.append((name, executable.parent / name))
    for name, source in external:
        if Path(name).name != name or not Path(source).is_dir():
            raise ValueError('Invalid external app resource')
        for path in sorted(Path(source).rglob('*')):
            if path.is_symlink():
                raise ValueError('External app resources cannot contain links')
            if path.is_file():
                files.append((name + '/' + path.relative_to(source).as_posix(), path))
    if len(dict(files)) != len(files):
        raise ValueError('Duplicate archive member')
    if not archive_matches(destination, files, platform):
        temporary = destination.with_name(f'.{destination.name}.{uuid.uuid4().hex}.tmp')
        try:
            if platform in ('windows', 'macos'):
                with zipfile.ZipFile(temporary, 'w', zipfile.ZIP_DEFLATED) as output:
                    for name, path in files:
                        info = zipfile.ZipInfo(name)
                        info.create_system = 3
                        info.compress_type = zipfile.ZIP_DEFLATED
                        info.external_attr = (0o100000 | member_mode(name, executable.name)) << 16
                        info.file_size = path.stat().st_size
                        with output.open(info, 'w') as member, path.open('rb') as source:
                            shutil.copyfileobj(source, member)
            else:
                with temporary.open('wb') as raw, gzip.GzipFile(filename='', fileobj=raw, mode='wb', mtime=0) as compressed:
                    with tarfile.open(fileobj=compressed, mode='w', dereference=True) as output:
                        for name, path in files:
                            info = output.gettarinfo(str(path), arcname=name)
                            info.uid = info.gid = info.mtime = 0
                            info.uname = info.gname = ''
                            info.mode = member_mode(name, executable.name)
                            with path.open('rb') as content:
                                output.addfile(info, content)
            temporary.replace(destination)
        finally:
            temporary.unlink(missing_ok=True)
    remove_older_versions(executable.parent, basename + '-', version, suffix)
    return destination


def mac_release(directory, slug, extension='pkg'):
    """Select a checksummed PKG from collected releases.

    Every current Mac app and command-line tool ships as a PKG; `zip` remains
    selectable only to read releases collected before that change.
    """
    import hashlib
    directory = Path(directory)
    if extension not in ('pkg', 'zip'):
        raise ValueError('Unsupported Mac release format: ' + extension)
    receipts = directory / 'SHA256SUMS'
    if not receipts.exists():
        return None
    candidates = []
    for line in receipts.read_text().splitlines():
        digest, name = line.split(None, 1)
        match = re.fullmatch(re.escape(slug) + r'-([0-9]+(?:\.[0-9]+)+)\.' + extension, name)
        if match:
            candidates.append((version_key(match[1]), match[1], name, digest))
    if not candidates:
        return None
    _, version, name, digest = max(candidates)
    path = directory / name
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(f'Mac release checksum mismatch: {path}')
    return path, version


def write_linux_installers(directory, catalog):
    """Generate the same plain-text script for the download button and curl."""
    template = Path(__file__).with_name('install-linux.sh').read_text()
    folder = Path(directory) / 'install'
    scripts = {}
    for app in [*catalog.get('apps', []), *catalog.get('tools', [])]:
        for item in app.get('downloads', []):
            if item.get('platform') != 'linux' or not item['url'].endswith('.tgz'):
                continue
            slug, executable = app['slug'], item.get('executable')
            if not executable:
                continue
            if (not re.fullmatch(r'[a-z0-9][a-z0-9-]*', slug)
                    or not re.fullmatch(r'[a-z0-9][a-z0-9-]*(?:\.run)?', executable)
                    or not re.fullmatch(r'downloads/[a-z0-9-]+/[a-z0-9][a-z0-9.-]*\.tgz', item['url'])
                    or not re.fullmatch(r'[0-9a-f]{64}', item['sha256'])):
                raise ValueError('Invalid Linux installer metadata for ' + slug)
            name = slug + '.sh'
            if name in scripts:
                raise ValueError('Duplicate Linux installer for ' + slug)
            args = ' --help' if app.get('interface') == 'console' else ''
            scripts[name] = (template.replace('@ARCHIVE@', item['url'])
                             .replace('@SHA256@', item['sha256'])
                             .replace('@EXECUTABLE@', executable).replace('@ARGS@', args))
    for path in folder.glob('*.sh'):
        if path.name not in scripts:
            path.unlink()
    if scripts:
        folder.mkdir(exist_ok=True)
        for name, script in scripts.items():
            (folder / name).write_bytes(script.encode('utf-8'))
