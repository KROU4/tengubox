"""Reproduce two signed Claude.app replacements on a clean macOS hosted runner."""

import hashlib
import http.client
import json
import os
import plistlib
import re
import signal
import subprocess
import sys
import time
from pathlib import Path

# Independent zip hashes pinned from Homebrew/homebrew-cask, Casks/c/claude.rb.
PACKAGES = (
    (
        "18.57950.2",
        "a2c398029e0bbd446dd069781ec3fae5d4c37b59",
        "124a5925238f007e130eee7e96cf2ce2cc56eedf8b7cf9742ed2034365784d80",
    ),
    (
        "19.9903.0",
        "12b14dcbe79700be693fe7914cb6e58b278f80f9",
        "a490fc5cd37a2a84cb46bfa8a06290ab47b38ab3ff301417171560be910a370e",
    ),
    (
        "19.9903.1",
        "f254c3e77c997354f53c20415f7be138de1bcb8e",
        "169aa653f368f3f78ca702d4d77f421a368f614d5b2c6caaeecfa2651c66f46e",
    ),
)
KEYS = (
    "DISABLE_TELEMETRY",
    "DISABLE_ERROR_REPORTING",
    "DISABLE_FEEDBACK_COMMAND",
    "DISABLE_GROWTHBOOK",
    "CLAUDE_CODE_DISABLE_FEATURE_FLAGS",
)
APP = Path.home() / "Applications" / "Claude.app"
ARCHIVE = APP / "Contents" / "Resources" / "app.asar"
ROOT = Path.home() / ".tengubox"
STATE = ROOT / "state.json"
LAUNCHER = ROOT / "bin" / "tengubox"
TEMP = Path(os.environ["RUNNER_TEMP"])
OBSERVE = TEMP / "observe"
OUTPUT = TEMP / "observations"


def command(*args):
    return subprocess.check_output(args, text=True, timeout=180).strip()


def digest(path):
    if not path.exists():
        return None
    with path.open("rb") as stream:
        result = hashlib.sha256()
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def snapshot():
    return {"asar": digest(ARCHIVE), "state": digest(STATE)}


def signature(app):
    command(
        "codesign", "--verify", "--strict", "-R",
        '=identifier "com.anthropic.claudefordesktop" and anchor apple generic '
        'and certificate leaf[subject.OU] = Q6L2SF6YDW',
        app,
    )
    with (app / "Contents" / "Info.plist").open("rb") as stream:
        return plistlib.load(stream)["CFBundleShortVersionString"]


def install_package(version, build, expected):
    url = f"https://downloads.claude.ai/releases/darwin/universal/{version}/Claude-{build}.zip"
    archive = TEMP / f"{version}.zip"
    command("curl", "--retry", "3", "-fsSL", url, "-o", archive)
    assert digest(archive) == expected, "Unexpected distribution digest"
    staged = TEMP / version
    command("ditto", "-x", "-k", archive, staged)
    candidate = staged / "Claude.app"
    assert signature(candidate) == version
    if APP.exists():
        command(OBSERVE, "replace", APP, candidate)
    else:
        APP.parent.mkdir(exist_ok=True)
        candidate.rename(APP)
    assert signature(APP) == version


def observe(pid):
    for _ in range(20):
        time.sleep(1)
        observed = json.loads(command(OBSERVE, "observe", str(pid)))
        if observed["finishedLaunching"] and observed["visibleWindows"]:
            break
    # Keep only expected opt-out names, never log or upload the raw environment.
    process = command("ps", "eww", "-p", str(pid), "-o", "command=")
    observed["optOutsSetInProcess"] = [
        key for key in KEYS if f"{key}=1" in process.split()
    ]
    endpoint = re.search(r"(?:^| )HTTPS_PROXY=http://127\.0\.0\.1:(\d+)\b", process)
    if endpoint:
        # A separate, labelled canary checks the live listener associated with
        # this launch. It is not counted as Desktop-originated traffic.
        proxy = http.client.HTTPConnection("127.0.0.1", int(endpoint[1]), timeout=5)
        try:
            proxy.request("POST", "http://canary.invalid/upgrade", body=b"probe")
            observed["localProxyCanaryStatus"] = proxy.getresponse().status
        finally:
            proxy.close()
    return observed


def stop(pid):
    try:
        os.kill(pid, signal.SIGTERM)
        for _ in range(20):
            time.sleep(0.5)
            os.kill(pid, 0)
    except ProcessLookupError:
        return
    raise RuntimeError("The observed application did not terminate")


def run():
    if sys.platform != "darwin" or os.getenv("RUNNER_ENVIRONMENT") != "github-hosted":
        raise SystemExit("Run only on a disposable GitHub-hosted macOS runner")
    if APP.exists() or ROOT.exists() or Path("/Applications/Claude.app").exists():
        raise SystemExit("Expected an empty installation")
    if any(key in os.environ for key in KEYS):
        raise SystemExit("Opt-out values must not be inherited from the CI runner")
    OUTPUT.mkdir()
    previous = {"asar": None, "state": None}
    for index, (version, build, expected) in enumerate(PACKAGES):
        print(f"Installing Claude {version}", flush=True)
        before = snapshot()
        assert before == previous
        install_package(version, build, expected)
        after = snapshot()
        assert after["state"] == before["state"], "Installer changed state"
        assert after["asar"] and before["asar"] != after["asar"]
        if index == 0:
            command("node", "dist/tengubox.cjs", "install")
        launcher = subprocess.Popen(
            [LAUNCHER, "desktop"], stdout=subprocess.PIPE, text=True
        )
        log = launcher.stdout.readline().strip()
        print(log, flush=True)
        pid = int(re.search(r"pid (\d+)", log).group(1))
        try:
            process = observe(pid)
            state = json.loads(STATE.read_text())
            launched = snapshot()
            result = {
                "version": version,
                "zipSha256": expected,
                "beforeInstall": before,
                "afterInstall": after,
                "afterLaunch": launched,
                "observed": process,
                "previousVersion": state.get("previousVersion"),
                "started": state["started"],
                "recordedAsar": state["archiveHash"],
                "recordedVersion": state["version"],
                "patches": state["patches"],
            }
            output = json.dumps(result, indent=2)
            print(output, flush=True)
            (OUTPUT / f"{version}.json").write_text(output + "\n")
            assert process["finishedLaunching"] and process["visibleWindows"] > 0
            assert process["bundle"] == "com.anthropic.claudefordesktop"
            assert process["optOutsSetInProcess"] == list(KEYS)
            assert process.get("localProxyCanaryStatus") == 204
            assert state["archiveHash"] == after["asar"] == launched["asar"]
            assert state["version"] == version
            assert before["state"] != launched["state"]
            if index:
                assert state["previousVersion"] == PACKAGES[index - 1][0]
            assert len(state["patches"]) == 2 and all(
                item["status"] == "applied to launch environment"
                for item in state["patches"]
            )
            previous = launched
        finally:
            stop(pid)
            events, _ = launcher.communicate(timeout=20)
            assert launcher.returncode == 0
            for line in events.splitlines():
                event = json.loads(line)
                if event.get("host") == "canary.invalid":
                    print("Local test request", event, flush=True)
                    assert event == {
                        "host": "canary.invalid", "method": "POST", "action": "sink", "bytes": 5
                    }
                    break
            else:
                raise RuntimeError("The launcher's own listener missed the canary")


if __name__ == "__main__":
    run()
