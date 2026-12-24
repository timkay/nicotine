"""Archive completed Apple apps without replacing their resources or signatures."""
import tempfile
from pathlib import Path
import zipfile


if __package__:
    from .build_paths import atomic_json
    from .distribution import remove_older_versions
    from .package_receipt import file_sha256
else:
    from build_paths import atomic_json
    from distribution import remove_older_versions
    from package_receipt import file_sha256


def zip_tree(root, output, prefix):
    with tempfile.TemporaryDirectory(dir=output.parent, prefix='.ipa-') as staging:
        temporary = Path(staging) / output.name
        with zipfile.ZipFile(temporary, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
            for path in sorted(root.rglob('*')):
                if path.is_file():
                    archive.write(path, str(Path(prefix) / path.relative_to(root)))
        temporary.replace(output)


def ios_archive(application, output, slug, version, signing):
    output.mkdir(parents=True, exist_ok=True)
    archive = output / f'{slug}-{version}.ipa'
    receipt = {'app': slug, 'version': version, 'file': archive.name,
               'runtime_sha256': file_sha256(application / 'NicotineIOS'),
               'bundle_sha256': file_sha256(application / 'app.nic'),
               'signing': signing, 'native_tested': False}
    zip_tree(application, archive, 'Payload/' + application.name)
    receipt.update(sha256=file_sha256(archive), bytes=archive.stat().st_size)
    atomic_json(output / 'BUILDINFO.json', receipt)
    remove_older_versions(output, slug + '-', version, '.ipa')
    return archive
