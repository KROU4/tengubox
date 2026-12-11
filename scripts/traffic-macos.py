"""Anonymous, process-filtered outbound packet lengths on a disposable macOS VM."""
import os
import signal
import json
import re
import sys
import time
import subprocess as sp
from pathlib import Path
from runpy import run_path

if sys.platform != "darwin" or os.getenv("RUNNER_ENVIRONMENT") != "github-hosted":
    raise SystemExit("A disposable hosted macOS VM is required")
helper = run_path("scripts/update-desktop.py")
version = sys.argv[1]
package = next(row for row in helper["PACKAGES"] if row[0] == version)
if helper["APP"].exists() or (Path.home() / "Library/Application Support/Claude").exists():
    raise SystemExit("Expected a fresh user profile")
helper["install_package"](*package)
sp.run(["node", "dist/tengubox.cjs", "install"], check=True)
out = Path(os.environ["RUNNER_TEMP"]) / "results"
out.mkdir()
os.environ["TENGUBOX_PROXY_LOG"] = "1"
# Limit capture at source to Claude processes and outgoing traffic only.
predicate = "(proc = 'Claude Helper' or proc = 'Claude' or eproc = 'Claude') and dir = 'out'"
def stop_observer(trace):
    # sudo may create a monitor and a separate process group on hosted macOS.
    processes = sp.check_output(["ps", "-axo", "pid=,ppid=,comm="], text=True)
    tree = {trace.pid}
    for _ in range(4):
        for line in processes.splitlines():
            pid, parent, command = line.strip().split(None, 2)
            if int(parent) in tree and Path(command).name in ("tcpdump", "sudo"):
                tree.add(int(pid))
    for line in processes.splitlines():
        pid, parent, command = line.strip().split(None, 2)
        if int(pid) in tree and Path(command).name == "tcpdump":
            sp.run(["sudo", "-n", "kill", "-INT", pid], check=True)
    try:
        trace.wait(timeout=5)
    except sp.TimeoutExpired:
        trace.terminate()
        trace.wait(timeout=10)

for phase in ("direct", "guard"):
    capture = out / (phase + "-lengths.txt")
    with capture.open("w") as lengths, (out / (phase+"-proxy.txt")).open("w") as log:
        trace = sp.Popen(["sudo","-n","/usr/sbin/tcpdump","-i","pktap,all","-Q",predicate,
                          "-k","NP","-l","-nn","-tt","-q","-s","96","tcp or udp"], stdout=lengths)
        query_file=helper["TEMP"]/(phase+"-queries.txt")
        with query_file.open("w") as questions:
            dns = sp.Popen(["sudo","-n","/usr/sbin/tcpdump","-i","pktap,all","-Q",predicate,
                           "-k","NP","-l","-nn","-tt","udp dst port 53"], stdout=questions)
        time.sleep(2)
        if trace.poll() is not None:
            raise RuntimeError("Packet observer unavailable")
        profile = "--user-data-dir=" + os.environ["RUNNER_TEMP"] + "/profile-" + phase
        if phase == "direct":
            app = sp.Popen([str(helper["APP"] / "Contents/MacOS/Claude"),profile],
                           stdout=sp.DEVNULL,stderr=sp.DEVNULL)
            pid = app.pid
        else:
            app = sp.Popen([helper["LAUNCHER"],"desktop",profile], stdout=log)
            for _ in range(60):
                match=re.search(r"pid (\d+) launched",(out/(phase+"-proxy.txt")).read_text())
                if match:
                    break
                time.sleep(.5)
            if not match:
                raise RuntimeError("No desktop launch event")
            pid=int(match[1])
        try:
            time.sleep(15)
            start = time.monotonic()
            duration = 1800 if phase=="guard" else 15
            while True:
                os.kill(pid,0)
                if trace.poll() is not None or app.poll() is not None:
                    raise RuntimeError("Observer or application stopped")
                elapsed = time.monotonic()-start
                item = {"version":version,"phase":phase,"time":time.time(),"elapsed":round(elapsed,2),
                        "packetLines":len(capture.read_text().splitlines())}
                print(item,flush=True)
                with (out / "samples.jsonl").open("a") as samples:
                    print(json.dumps(item),file=samples)
                if elapsed>=duration: break
                time.sleep(min(60,duration-elapsed))
        finally:
            os.kill(pid,signal.SIGTERM)
            app.wait(timeout=20)
            stop_observer(trace)
            if dns.poll() is None:
                stop_observer(dns)
            else:
                print("DNS observer stopped",dns.returncode,flush=True)
        if not capture.stat().st_size:
            print("No matching packets, cannot infer silence",flush=True)
        from collections import Counter
        names = Counter()
        for line in query_file.read_text().splitlines():
            match = re.search(r"(?:A|AAAA|HTTPS)\? ([a-z0-9._-]+)\.",line,re.I)
            if match:
                # Abstract dynamic labels. The runner has no signed-in user.
                name = re.sub(r"\b[a-f0-9]{10,}\.", "*.", match[1].lower())
                names[name] += 1
        (out / (phase+"-dns.json")).write_text(json.dumps(names, indent=2))
        print("Observed DNS question counts", names, flush=True)
