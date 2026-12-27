"""No builds or simulators. Run with python3 -B native/apple/Scripts/test_audit.py."""
from contextlib import redirect_stdout
import io
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import MagicMock, patch

import audit
import scale


def runtime(version, *models, **attributes):
    return dict({
        "identifier": "com.apple.CoreSimulator.SimRuntime.iOS-" + version.replace(".", "-"),
        "version": version, "isAvailable": True,
        "supportedDeviceTypes": [{"productFamily": model.split("-")[0],
                                  "identifier": "com.apple.CoreSimulator.SimDeviceType." + model}
                                 for model in models],
    }, **attributes)


class AuditTests(unittest.TestCase):
    def test_dynamic_type_must_cover_both_sides_of_double_size(self):
        self.assertFalse(scale.scaling_errors(True, [100, 131.25, 181.25, 218.75]))
        for sample in [[131, 181, 219], [90, 131, 181, 219], [100, 100, 181, 219],
                       [100, 131, 181, 181], [100, 131, 218, 219], [100, 131, 102, 300]]:
            self.assertTrue(scale.scaling_errors(True, sample))
        self.assertFalse(scale.scaling_errors(False, [100, 130.8, 200]))
        self.assertTrue(scale.scaling_errors(False, [100, 130.8, 218.75]))

    def test_preferred_model_and_installed_alternative(self):
        inventory = [runtime("18.0", "iPhone-16e"), runtime("26.3", "iPhone-17", "iPad-Air"),
                     runtime("26.10", "iPhone-17", "iPhone-16e")]
        phone, version = audit.simulator("iphone", inventory)
        self.assertTrue(phone.endswith(".iPhone-16e"))
        self.assertTrue(version.endswith("iOS-26-10"))
        tablet, version = audit.simulator("ipad", inventory)
        self.assertTrue(tablet.endswith(".iPad-Air"))
        self.assertTrue(version.endswith("iOS-26-3"))

    def test_reject_ineligible_runtimes_and_wrong_family(self):
        inventory = [runtime("17.5", "iPhone-16e"), runtime("26.1", "iPhone-16e", isAvailable=False),
                     runtime("26.2", "iPhone-16e", supportedArchitectures=["x86_64"]),
                     runtime("26.3", "iPhone-16e", isInternal=True), runtime("26.4", "iPad-Air")]
        with self.assertRaisesRegex(RuntimeError, "iPhone simulator"):
            audit.simulator("iphone", inventory)

    def test_ci_is_not_a_local_runner(self):
        with patch.dict(os.environ, {}, clear=True), self.assertRaisesRegex(RuntimeError, "GitHub-hosted"):
            audit.hosted_xcode()

    def test_ci_preserves_failures_and_only_records_synthetic_findings(self):
        def process(status):
            context = MagicMock()
            child = context.__enter__.return_value
            child.stdout = ["Unrelated build output\n", "Accessibility [chat] Hit area is too small: Save\n"]
            child.wait.return_value = status
            return context

        with tempfile.TemporaryDirectory(prefix="ct-native-audit-check-") as directory:
            pictures = Path(directory)
            with patch.object(audit, "hosted_xcode", return_value="/test"), patch.object(audit.subprocess, "run"), \
                    patch.object(audit.subprocess, "Popen", side_effect=[process(n) for n in (1, 0, 1, 0)]) as start, \
                    redirect_stdout(io.StringIO()), self.assertRaisesRegex(RuntimeError, "iphone, mac"):
                audit.hosted(pictures)
            self.assertEqual([call.args[0][3] for call in start.call_args_list], ["iphone", "ipad", "mac", "mac"])
            self.assertIn("--picture-only", start.call_args_list[-1].args[0])
            log = (pictures / "apple-audit.log").read_text()
            self.assertNotIn("Unrelated build output", log)
            self.assertIn("Hit area is too small: Save", log)
            self.assertIn("mac failed", log)


if __name__ == "__main__":
    unittest.main()
