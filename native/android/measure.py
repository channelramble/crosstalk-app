"""Run the 20-minute workload on the same disposable Android emulator as ci-smoke.sh."""
from pathlib import Path
import os
import subprocess
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import test_hub


def main():
    if sys.platform != "linux":
        raise SystemExit("Run this on the Linux CI emulator worker.")
    os.environ["CT_NATIVE_SPEED"] = "1"
    with test_hub.locks(), tempfile.TemporaryDirectory(prefix="ct-native-android-speed-", dir=test_hub.TEMP) as root:
        with test_hub.preview_server(root) as code:
            subprocess.run(["bash", "-ec", 'source ./ci-hub.sh; run_test StreamingMemory'],
                           cwd=Path(__file__).resolve().parent, env=test_hub.clean_env(), input=code + "\n",
                           text=True, check=True, timeout=1350)


if __name__ == "__main__":
    main()
