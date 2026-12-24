"""Build inspectable runtime assets from reviewed notice files, without network access."""
import hashlib
import struct
import zlib
from pathlib import Path, PurePosixPath

MAGIC = b'NICAS01\n'
HEADER = struct.Struct('<8sIII32s')


def c_bytes(data):
    return '\n'.join('"' + ''.join(f'\\{byte:03o}' for byte in data[i:i + 64]) + '"'
                     for i in range(0, len(data), 64)) + '\n'


def asset(name, content):
    """Self-describing record, discoverable without executing the engine."""
    name = name.encode('utf-8')
    packed = zlib.compress(content, 9)
    return HEADER.pack(MAGIC, len(name), len(packed), len(content), hashlib.sha256(content).digest()) + name + packed


def render_header(root):
    root = Path(root)
    output = ['/* Generated compressed runtime assets; edit src/licenses/. */\n',
              'static const unsigned char runtime_assets[] =\n']

    def include(path, name=None):
        output.append(c_bytes(asset('licenses/' + (name or path.name), path.read_bytes())))

    include(root / 'src/licenses/INTRODUCTION.txt')
    include(root / 'vendor/quickjs/LICENSE', 'QUICKJS.txt')
    include(root / 'src/licenses/QUICKJS-COPYRIGHTS.txt')
    include(root / 'src/licenses/LIBFFI.txt')
    include(root / 'src/licenses/UNICODE.txt')
    include(root / 'vendor/tinf/LICENSE', 'TINF.txt')
    output.append('#ifdef _WIN32\n')
    for name in ['MINGW-W64.txt', 'MINGW-CRT.txt', 'WINPTHREADS.txt']:
        include(root / 'src/licenses' / name)
    output.append('#endif\n#if defined(__GNUC__) && !defined(__clang__)\n')
    for name in ['GCC-EXCEPTION.txt', 'GPL-3.txt']:
        include(root / 'src/licenses' / name)
    output.append('#endif\n#if defined(__linux__) && defined(__GLIBC__) && !defined(_WIN32)\n')
    for name in ['GLIBC.txt', 'LGPL-2.1.txt']:
        include(root / 'src/licenses' / name)
    output.append('#endif\n;\n')
    return ''.join(output)


def unpack_assets(binary):
    """Find checked runtime assets in a compiled engine, without running it."""
    assets, position = {}, 0
    while True:
        position = binary.find(MAGIC, position)
        if position < 0:
            return assets
        start = position
        position += len(MAGIC)
        if start + HEADER.size > len(binary):
            continue
        _, names, stored, expanded, checksum = HEADER.unpack_from(binary, start)
        if not 0 < names <= 4096 or stored > 16 * 1024**2 or expanded > 16 * 1024**2:
            continue
        name_start = start + HEADER.size
        end = name_start + names + stored
        if end > len(binary):
            continue
        try:
            name = binary[name_start:name_start + names].decode('utf-8')
            if not name or '\0' in name or '\\' in name or ':' in name or PurePosixPath(name).is_absolute() or '..' in name.split('/') or PurePosixPath(name).as_posix() != name:
                continue
            decoder = zlib.decompressobj()
            content = decoder.decompress(binary[name_start + names:end], expanded + 1)
            if len(content) != expanded or not decoder.eof or decoder.unused_data or decoder.unconsumed_tail:
                continue
        except (UnicodeError, zlib.error):
            continue
        if hashlib.sha256(content).digest() != checksum:
            continue
        if name in assets:
            raise ValueError('Duplicate runtime asset: ' + name)
        assets[name] = content
        position = end
