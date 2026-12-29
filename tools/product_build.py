"""Build one product in a disposable source tree from its pinned framework."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[1]


def stage(root, product, revision, workspace):
    with tempfile.TemporaryFile() as archive:
        subprocess.run(['git', 'archive', revision, 'js', 'src', 'vendor', 'tools',
                        'apps/launch', 'CMakeLists.txt', 'Makefile'], cwd=root, check=True, stdout=archive)
        archive.seek(0)
        with tarfile.open(fileobj=archive) as source:
            source.extractall(workspace, filter='data')
    files = subprocess.check_output(['git', 'ls-files', '-z', '--cached', '--others',
                                     '--exclude-standard', '--', 'apps', 'tests'], cwd=product)
    for name in filter(None, os.fsdecode(files).split('\0')):
        path = product / name
        if not path.exists():
            continue
        if not path.is_file() or path.is_symlink() or not path.resolve().is_relative_to(product):
            raise ValueError(f'Unexpected product source: {name}')
        target = workspace / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, target)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['test', 'linux', 'windows', 'macos', 'universal', 'android'])
    parser.add_argument('--app', help='Application directory name')
    parser.add_argument('--prebuilt', type=Path, help='Nicotine checkout with prebuilt engines and host scanner')
    args = parser.parse_args()
    product = Path.cwd().resolve()
    revision = (product / 'nicotine.lock').read_text().strip()
    app = args.app or json.loads((product / 'product.json').read_text())['app']
    if app not in [p.parent.name for p in (product / 'apps').glob('*/resource.json')]:
        parser.error('Unknown application')
    metadata = json.loads((product / 'apps' / app / 'resource.json').read_text())
    if args.action not in ('test', 'universal') and args.action not in metadata['platforms']:
        parser.error(f'{app} does not support {args.action}')
    env = dict(os.environ, NICOTINE_BUILD_INTERNAL='1')
    env.pop('NICOTINE_RELEASE', None)
    cache = product / '.cache'
    cache.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=cache, prefix='build-') as directory:
        workspace = Path(directory)
        stage(ROOT, product, revision, workspace)
        def run(*command):
            subprocess.run(command, cwd=workspace, env=env, check=True)
        if args.action == 'test':
            tests = json.loads((product / 'product.json').read_text())['tests']
            for test in tests:
                run('node', test)
            print(f'{len(tests)} product checks passed')
            return
        host = {'linux':'linux', 'darwin':'macos', 'win32':'windows'}[sys.platform]
        flags = []
        source = args.prebuilt.resolve() if args.prebuilt else product
        python = source / '.cache/build/python'
        env['PYTHONPATH'] = os.pathsep.join(filter(None, (str(python), env.get('PYTHONPATH'))))
        if args.action == 'android':
            # Keep debug identity private and stable across rebuilds. Reuse downloaded
            # SDK dependencies, never the framework checkout's signing credentials.
            for folder in ['android', 'build/relay-remote-kotlin', 'toolchains']:
                target = cache / folder
                target.mkdir(parents=True, exist_ok=True)
                link = workspace / '.cache' / folder
                link.parent.mkdir(parents=True, exist_ok=True)
                if sys.platform == 'win32':
                    subprocess.run(['cmd', '/c', 'mklink', '/J', link, target], check=True)
                else:
                    link.symlink_to(target, target_is_directory=True)
            if args.prebuilt:
                for folder in ['android/artifacts', 'toolchains']:
                    depot = source / '.cache' / folder
                    if depot.is_dir():
                        (cache / folder).mkdir(parents=True, exist_ok=True)
                        for item in depot.iterdir():
                            if item.is_file() and not (cache / folder / item.name).exists():
                                shutil.copy2(item, cache / folder / item.name)
        if args.prebuilt:
            scanner = source / 'build' / host / ('nicotine.exe' if host == 'windows' else 'nicotine')
            flags.extend(['--scanner-runtime', scanner])
            if args.action != 'android':
                flags.append('--prebuilt')
                if args.action != 'universal':
                    runtime = source / 'build' / args.action / ('nicotine.exe' if args.action == 'windows' else 'nicotine')
                    destination = workspace / 'build' / args.action / runtime.name
                    destination.parent.mkdir(parents=True)
                    shutil.copy2(runtime, destination)
            else:
                flags.extend(['--runtime-cache', source / '.cache/build/android/runtime'])
                flags.append('--prebuilt')
        if args.action == 'android':
            if not args.prebuilt:
                flags.extend(['--ffi-source', product / '.cache/libffi/src'])
            run(sys.executable, 'tools/build_android.py', '--app', app, *flags)
        else:
            run(sys.executable, 'tools/build.py', '--local', '--platform', args.action, '--app', app, *flags)
        output = workspace / ('.cache/nicotine-universal' if args.action == 'universal'
                              else 'build/' + args.action)
        destination = product / 'build' / args.action / app
        if args.action == 'android':
            output /= app
        if not output.is_dir() or not any(output.iterdir()):
            raise RuntimeError('No build output')
        shutil.copytree(output, destination, dirs_exist_ok=True)
        print(f'Built {app} with Nicotine {revision} in {destination}')


if __name__ == '__main__':
    main()
