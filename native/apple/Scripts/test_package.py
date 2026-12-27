"""Lightweight release guards. Run with python3 -B native/apple/Scripts/test_package.py."""
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import package


class PackageTests(unittest.TestCase):
    def test_counter_carry(self):
        for counter, version in [(1, "1.0.1"), (9999, "1.99.99"), (10000, "2.0.0"), (99989999, "9999.99.99")]:
            with self.subTest(counter=counter), patch.dict(os.environ, GITHUB_RUN_NUMBER=str(counter)):
                self.assertEqual(package.build_number(), version)

    def test_reject_invalid_counters(self):
        for n in ("-1", "0", "99990000", "n/a"):
            with self.subTest(n=n), patch.dict(os.environ, GITHUB_RUN_NUMBER=n):
                with self.assertRaises((ValueError, RuntimeError)):
                    package.build_number()

    def test_existing_outputs_are_untouched(self):
        with tempfile.TemporaryDirectory(prefix="ct-native-pkg-") as temp:
            for platform, name in package.OUTPUT.items():
                destination = Path(temp) / name
                destination.write_bytes(b"existing")
                with self.assertRaisesRegex(RuntimeError, "empty output directory"):
                    package.package(platform, Path(temp))
                self.assertEqual(destination.read_bytes(), b"existing")


if __name__ == "__main__":
    unittest.main()
