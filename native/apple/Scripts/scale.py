"""Compare messages, cards, buttons and placeholders with matching native labels. Changes only a fresh simulator."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import uuid

from preview import (BUNDLE, DEVICES, PREVIEW_PORT, SIMCTL, build, clean_env, expect, launch_mac,
                     locks, preview_server, request, sim, space)


def scaling_errors(mobile, percentages):
    if len(percentages) != (4 if mobile else 3):
        return ["A text size measurement is missing"]
    if not mobile:
        return [f"{target}% system text did not reach the native label" for target, actual in
                zip((100, 130, 200), percentages) if abs(actual - target) > 2]
    # UIKit has no continuous text-size slider. Require both adjacent categories
    # to bracket 200% and compare the real native and WebKit text at each setting.
    baseline, ordinary, below, above = percentages
    failures = []
    if abs(baseline - 100) > 2:
        failures.append("The default Dynamic Type setting did not reach the native label")
    if abs(ordinary - 130) > 3:
        failures.append("The 130% Dynamic Type setting did not reach the native label")
    if not 175 <= below <= 200 <= above <= 225:
        failures.append("The accessibility sizes did not bracket 200%")
    return failures


def measure(app, scratch, destination, udid=None):
    if udid:
        sim("install", udid, app)
        shutil.rmtree(scratch / "build")
        output = Path(sim("get_app_container", udid, BUNDLE, "data")) / "Documents"
    else:
        output = scratch / "mac"
    output.mkdir(exist_ok=True)
    with preview_server(scratch) as first_code:
        steps = ["large", "extra-extra-extra-large", "accessibility-large", "accessibility-extra-large"] if udid else [13, 17, 26]
        failures = []
        percentages = []
        for index, size in enumerate(steps):
            space(4.45)
            code = first_code
            if index:
                token = json.loads((scratch / f"crosstalk-browser-state-{PREVIEW_PORT}.json").read_text())["token"]
                code = json.loads(request(PREVIEW_PORT, "/api/pairing-codes", token))["code"]
            env = dict(CT_STAGE="scale", CT_CODE=code, CT_PROFILE=str(uuid.uuid4()))
            if udid:
                sim("ui", udid, "content_size", size)
                child = dict(clean_env(), **{"SIMCTL_CHILD_" + k: v for k, v in env.items()})
                subprocess.run([*SIMCTL, "launch", udid, BUNDLE], check=True, env=child, timeout=40)
                try:
                    expect(output, "scale.json")
                finally:
                    sim("terminate", udid, BUNDLE)
            else:
                with launch_mac(app, env, output, font_size=size) as process:
                    try:
                        expect(output, "scale.json", process)
                    finally:
                        if process.poll() is None:
                            process.terminate()
            report = output / "scale.json"
            sample = json.loads(report.read_text())
            report.unlink()
            measured = 100 * sample["messageNative"] / sample["messageBase"]
            print(destination, size or "current system setting", sample, "native percentage", round(measured, 1))
            percentages.append(measured)
            for item in ("message", "approval", "button", "placeholder"):
                if abs(sample[item + "Native"] - sample[item + "Web"]) > 1:
                    failures.append(f"{size or 'System'} {item} and native label differ by more than one point")
            if sample["placeholderSpace"] < -1:
                failures.append(f"{size or 'System'} placeholder does not have room for a full line")
        failures.extend(scaling_errors(bool(udid), percentages))
        if udid:
            print("Nearest settings around 200%:", [round(p, 1) for p in percentages[-2:]])
        if failures:
            raise RuntimeError("; ".join(failures))


def check(platform):
    with locks(), tempfile.TemporaryDirectory(prefix="ct-apple-scale-", dir="/tmp") as work:
        scratch = Path(work)
        space(6.45 if platform in DEVICES else 5.0)
        app = build(scratch, platform in DEVICES)
        if platform == "mac":
            measure(app, scratch, platform)
            return
        space(5.8)
        udid = sim("create", "Crosstalk text test", "com.apple.CoreSimulator.SimDeviceType." + DEVICES[platform],
                   "com.apple.CoreSimulator.SimRuntime.iOS-27-0")
        try:
            sim("boot", udid)
            sim("bootstatus", udid)
            measure(app, scratch, platform, udid)
        finally:
            subprocess.run([*SIMCTL, "shutdown", udid], stderr=subprocess.DEVNULL)
            sim("delete", udid)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("platform", choices=["iphone", "ipad", "mac"])
    check(parser.parse_args().platform)
