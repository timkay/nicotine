"""Retire renamed app deliveries explicitly declared by app-owned manifests.

Only hash-matching receipt entries are removed. Unknown files, runtimes and
releases newer than the replacement are retained. Called by successful builds;
this module does not inspect or modify running applications.
"""
import hashlib
import json
from pathlib import Path
import re


def version(value):
    return tuple(map(int, value.split('.'))) if isinstance(value, str) and re.fullmatch(r'\d+(?:\.\d+)*', value) else None


def delivery_version(output, relative, old, manifest):
    archive = re.fullmatch(re.escape(old) + r'-(\d+(?:\.\d+)*)\.(?:zip|tgz|tar\.gz|dmg|pkg)', relative)
    if archive:
        return version(archive[1])
    if relative.startswith(old + '.app/'):
        index = json.loads((output / (old + '.app/Contents/Resources/resource.json')).read_text())
    elif (relative in (old, old + '.run', old + '.exe', old + '.nic') or
          re.fullmatch(r'bundles?/' + re.escape(old) + r'\.nic', relative) or
          re.fullmatch(r'(?:bundles?/)?' + re.escape(old) + r'-v\d+(?:\.\d+)*\.nic', relative)):
        if __package__:
            from .package import unpack
        else:
            from package import unpack
        _, _, index = unpack(output / relative)
    else:
        return None
    metadata = index.get('components', {}).get('apps/' + old + '/resource.json', {})
    if metadata.get('identifier') != manifest.get('identifier'):
        return None
    return version(metadata.get('version'))


def prune(output, manifests, template_cache=None):
    output = Path(output)
    info_path, sums_path = output / 'BUILDINFO.json', output / 'SHA256SUMS'
    if not info_path.is_file() or not sums_path.is_file():
        return []
    info = json.loads(info_path.read_text())
    receipts = {}
    for line in sums_path.read_text().splitlines():
        match = re.fullmatch(r'([0-9a-f]{64})  (.+)', line)
        if match:
            receipts[match[2]] = match[1]
    removed = []
    for manifest in manifests.values():
        replacement = version(manifest.get('version'))
        for old in manifest.get('replaces', []):
            if not replacement or not isinstance(old, str) or not re.fullmatch(r'[a-z0-9][a-z0-9-]*', old) or old in manifests or old == 'nicotine':
                continue
            for relative, checksum in list(receipts.items()):
                if not relative.startswith((old, "bundle/" + old, "bundles/" + old)):
                    continue
                path = Path(relative)
                if path.is_absolute() or '..' in path.parts:
                    continue
                artifact = output / path
                if not artifact.is_file() or artifact.is_symlink() or not artifact.resolve().is_relative_to(output.resolve()):
                    continue
                try:
                    previous = delivery_version(output, relative, old, manifest)
                except (ValueError, OSError, KeyError):
                    previous = None
                if previous is None:
                    continue
                if previous > replacement:
                    print(f'Retaining {artifact}: newer version', flush=True)
                    continue
                if hashlib.sha256(artifact.read_bytes()).hexdigest() != checksum:
                    print(f'Retaining {artifact}: differs from build receipt', flush=True)
                    continue
                removed.append(relative)
            # Read all bundle metadata before removing any of its files.
            for relative in removed:
                if relative not in receipts:
                    continue
                if relative.endswith('.dmg'):
                    if __package__:
                        from .macos_dmg_template import preserve
                    else:
                        from macos_dmg_template import preserve
                    if template_cache is None:
                        preserve(output / relative)
                    else:
                        preserve(output / relative, template_cache)
                (output / relative).unlink()
                receipts.pop(relative)
                info.get('artifacts', {}).pop(relative, None)
            bundle = output / (old + '.app')
            if bundle.is_dir() and not bundle.is_symlink():
                for directory in sorted((p for p in bundle.rglob('*') if p.is_dir() and not p.is_symlink()), key=lambda p:len(p.parts), reverse=True):
                    if not any(directory.iterdir()):
                        directory.rmdir()
                if not any(bundle.iterdir()):
                    bundle.rmdir()
    if removed:
        info_path.write_text(json.dumps(info, indent=2) + '\n')
        receipts['BUILDINFO.json'] = hashlib.sha256(info_path.read_bytes()).hexdigest()
        sums_path.write_text(''.join(f'{digest}  {name}\n' for name, digest in sorted(receipts.items())))
        print(f'Removed {len(removed)} replaced app delivery files from {output}', flush=True)
    return removed
