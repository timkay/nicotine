"""Format 5: self-describing files concatenated, then compressed once."""
import hashlib
import json
from pathlib import Path, PurePosixPath
import struct
import sys
import zlib
try:
    from .bundle_signing import signature_block, prefix_size, verify_bundle
except ImportError:
    from bundle_signing import signature_block, prefix_size, verify_bundle

MAGIC = b'NICOPK05'
FOOTER = struct.Struct('<QQ32s8s')
RECORD = struct.Struct('<II')
BOOTSTRAP = '@nicotine/bootstrap.js'
MANIFEST = '@nicotine/bundle.json'


def safe_path(name):
    return (isinstance(name, str) and bool(name) and '\0' not in name
            and '\\' not in name and ':' not in name
            and not PurePosixPath(name).is_absolute()
            and all(part not in ('', '.', '..') for part in name.split('/')))


def record(name, data, attributes=None):
    metadata = dict(attributes or {}, name=name, sha256=hashlib.sha256(data).hexdigest())
    header = json.dumps(metadata, ensure_ascii=False, separators=(',', ':')).encode()
    # contentLength includes metadata + file bytes, but excludes these two fields.
    return RECORD.pack(len(header) + len(data), len(header)) + header + data


def wrap_records(binary, expanded, *, unsigned=False):
    """Compress the writer's exact record bytes and sign the resulting payload."""
    build_python = str(Path(__file__).resolve().parents[1] / '.cache/build/python')
    if build_python not in sys.path:
        sys.path.insert(0, build_python)
    try:
        import deflate
    except ImportError as error:
        raise RuntimeError('Bundle writers require deflate==0.8.1. See docs/PACKAGING.md.') from error
    if deflate.__version__ != '0.8.1':
        raise RuntimeError(f'Bundle writers require deflate==0.8.1, found {deflate.__version__}. See docs/PACKAGING.md.')
    packed = deflate.zlib_compress(expanded, 10)
    payload = packed + FOOTER.pack(len(packed), len(expanded), hashlib.sha256(expanded).digest(), MAGIC)
    return binary + (b'' if unsigned else signature_block(payload)) + payload


def encode(binary, payload, manifest, read_content, *, unsigned=False, bootstrap=None):
    if bootstrap is None:
        bootstrap = (Path(__file__).resolve().parents[1] / 'js/bootstrap.js').read_bytes()
    records = [record(BOOTSTRAP, bootstrap, dict(kind='bootstrap',
               description='Initialize native interop and load the application source tree.'))]
    for name, item in manifest['files'].items():
        if name in (BOOTSTRAP, MANIFEST):
            continue
        if not safe_path(name) or name.startswith('@nicotine/'):
            raise ValueError('Unsafe module path: ' + name)
        content = read_content(payload, item)
        attributes = {key: value for key, value in item.items()
                      if key not in ('offset', 'length', 'compression', 'expanded_length', 'sha256')}
        records.append(record(name, content, attributes))
    metadata = {key: value for key, value in manifest.items()
                if key not in ('files', 'source_sha256', 'archive', '_source_paths')}
    metadata['format'] = 5
    records.append(record(MANIFEST, json.dumps(metadata, ensure_ascii=False, separators=(',', ':')).encode(),
                          dict(kind='manifest', description='Application entry and consolidated component metadata.')))
    return wrap_records(binary, b''.join(records), unsigned=unsigned)


def decode(data):
    if len(data) < FOOTER.size:
        raise ValueError('Missing record bundle footer')
    stored, expanded_size, expected, magic = FOOTER.unpack(data[-FOOTER.size:])
    start = len(data) - FOOTER.size - stored
    # Each DEFLATE length/distance pair consumes at least two bits and
    # produces at most 258 bytes. Reject impossible footer sizes before zlib.
    if (magic != MAGIC or start <= 0 or not stored or not expanded_size or
            expanded_size >= sys.maxsize or expanded_size > 1032 * stored):
        raise ValueError('Invalid record bundle footer')
    prefix = prefix_size(data, start)
    if prefix != start and not verify_bundle(data):
        raise ValueError('Invalid bundle signature')
    decoder = zlib.decompressobj()
    try:
        expanded = decoder.decompress(data[start:-FOOTER.size], expanded_size + 1)
    except zlib.error as error:
        raise ValueError('Invalid compressed bundle') from error
    if len(expanded) != expanded_size or not decoder.eof or decoder.unused_data or decoder.unconsumed_tail:
        raise ValueError('Invalid expanded bundle size')
    if hashlib.sha256(expanded).digest() != expected:
        raise ValueError('Bundle hash mismatch')
    files, manifest, at = {}, None, 0
    while at < len(expanded):
        if len(expanded) - at < RECORD.size:
            raise ValueError('Truncated file record')
        content_size, metadata_size = RECORD.unpack_from(expanded, at)
        begin = at + RECORD.size
        end = begin + content_size
        if metadata_size > content_size or end > len(expanded):
            raise ValueError('Invalid file record lengths')
        item = json.loads(expanded[begin:begin + metadata_size])
        if not isinstance(item, dict):
            raise ValueError('File metadata must be an object')
        name = item.pop('name', None)
        if not safe_path(name) or name in files:
            raise ValueError('Unsafe or duplicate record path')
        bootstrap_name = name == BOOTSTRAP
        if not files:
            if not bootstrap_name or item.get('kind') != 'bootstrap':
                raise ValueError('First record must be the bootstrap')
        elif bootstrap_name or item.get('kind') == 'bootstrap':
            raise ValueError('Only the first record may be a bootstrap')
        offset = begin + metadata_size
        content = expanded[offset:end]
        if item.get('sha256') != hashlib.sha256(content).hexdigest():
            raise ValueError('File hash mismatch: ' + name)
        item.update(offset=offset, length=len(content))
        files[name] = item
        if name == MANIFEST:
            manifest = json.loads(content)
        at = end
    if not isinstance(manifest, dict) or manifest.get('format') != 5 or manifest.get('entry') not in files:
        raise ValueError('Missing bundle entry or manifest')
    manifest.update(files=files, source_sha256=expected.hex(),
                    archive=dict(stored_size=stored, expanded_size=expanded_size, footer_size=FOOTER.size))
    return data[:prefix], expanded, manifest


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description='Wrap and sign an expanded record stream from standard input.')
    parser.add_argument('command', choices=['wrap-and-sign'])
    parser.parse_args()
    sys.stdout.buffer.write(wrap_records(b'', sys.stdin.buffer.read()))
