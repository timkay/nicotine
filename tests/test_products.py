"""Exercise product pins, live edits and transport of a frozen product tree."""
from pathlib import Path
import subprocess
import tempfile
import unittest

from tools import products


class Products(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = root = Path(temp.name)
        self.repo = repo = root / 'products/demo'
        (root / 'apps').mkdir()
        (repo / 'apps/example').mkdir(parents=True)
        self.source = repo / 'apps/example/app.js'
        self.source.write_text('pinned')
        (repo / 'apps/example/resource.json').write_text('{}')
        (root / '.gitmodules').write_text('[submodule "products/demo"]\n path = products/demo\n url = ./demo\n')
        for directory in [repo, root]:
            self.git(directory, 'init', '-q')
            self.git(directory, 'add', '.')
            self.git(directory, '-c', 'user.email=test@example.invalid', '-c', 'user.name=Test',
                     'commit', '-qm', 'initial')

    @staticmethod
    def git(directory, *args):
        subprocess.run(['git', *args], cwd=directory, check=True, capture_output=True)

    def test_mount_and_release(self):
        with self.assertRaises(ValueError):
            list(products.app_paths(self.root))
        self.assertEqual(products.mount(self.root, False), 2)
        self.assertEqual(products.mount(self.root, False), 2)
        self.assertIn('apps/example/app.js', list(products.app_paths(self.root, clean=True)))
        self.source.write_text('editing')
        self.assertEqual((self.root / 'apps/example/app.js').read_text(), 'editing')
        with self.assertRaises(ValueError):
            list(products.app_paths(self.root, clean=True))
        output = self.root / 'release'
        products.export_apps(self.root, output, 'HEAD')
        self.assertEqual((output / 'apps/example/app.js').read_text(), 'pinned')
        self.assertFalse((output / 'products').exists())

    def test_no_overwrite(self):
        (self.root / 'apps/example').mkdir()
        with self.assertRaises(FileExistsError):
            products.mount(self.root, False)
