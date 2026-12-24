#!/usr/bin/env python3
"""Rebuild Android runtime libraries without packaging or restarting any app.

python3 tools/build_android_runtime.py --abis arm64-v8a
Uses the maintained build_android.compile_engine path and existing SDK/libffi.
"""
import argparse
from pathlib import Path
from build_android import ROOT, compile_engine


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--sdk', type=Path, default=Path.home() / '.local/share/android-sdk')
    parser.add_argument('--ndk', default='28.2.13676358')
    parser.add_argument('--ffi-source', type=Path, default=ROOT / '.cache/libffi/src')
    parser.add_argument('--abis', nargs='+', choices=['arm64-v8a', 'x86_64'], default=['arm64-v8a'])
    parser.add_argument('--output', type=Path, default=ROOT / '.cache/build/android/runtime')
    args = parser.parse_args()
    for abi in args.abis:
        compile_engine(args.sdk, args.sdk / 'ndk' / args.ndk, args.ffi_source.resolve(), abi, args.output.resolve())


if __name__ == '__main__':
    main()
