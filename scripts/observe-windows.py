"""Sample visible remote endpoints of a test process and its descendants."""

import json
import sys
import time

import psutil


def observe(pid, path, duration):
    root = psutil.Process(pid)
    start = time.monotonic()
    seen = set()
    with open(path, "x", encoding="utf-8") as out:
        while time.monotonic() - start < duration:
            try:
                procs = [root, *root.children(recursive=True)]
            except psutil.NoSuchProcess:
                break
            for process in procs:
                try:
                    for connection in process.net_connections(kind="inet"):
                        if not connection.raddr:
                            continue
                        key = (
                            process.pid,
                            connection.laddr.port,
                            connection.raddr.ip,
                            connection.raddr.port,
                            connection.status,
                        )
                        if key not in seen:
                            seen.add(key)
                            print(
                                json.dumps([round(time.monotonic() - start, 3), *key]),
                                file=out,
                                flush=True,
                            )
                except (psutil.NoSuchProcess, psutil.AccessDenied):
                    continue
            time.sleep(0.35 if time.monotonic() - start > 90 else 0.07)
        print(
            json.dumps(
                {
                    "elapsed": round(time.monotonic() - start, 2),
                    "observations": len(seen),
                }
            ),
            file=out,
        )


if __name__ == "__main__":
    observe(int(sys.argv[1]), sys.argv[2], float(sys.argv[3]))
