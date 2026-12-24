"""Embed platform license assets; executable bootstrap source stays in the bundle."""
import pathlib
import sys
from embed_licenses import render_header

root = pathlib.Path(__file__).resolve().parents[1]
pathlib.Path(sys.argv[1]).write_text(render_header(root), encoding='utf-8')
