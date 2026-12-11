"""Recount the committed, anonymous Desktop observations. No network access."""

import json
import re
from collections import Counter
from ipaddress import ip_address
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "docs/evidence/desktop"
PACKET = re.compile(r" > (\S+)\.(\d+): (tcp |UDP, length )(\d+)$")


def records(path):
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


def packet_counts(lines):
    counts, lengths = Counter(), Counter()
    for line in lines:
        match = PACKET.search(line)
        if not match:
            raise ValueError(f"Unknown packet format: {line[:120]}")
        host, port, kind, size = match.groups()
        protocol = "udp" if kind.startswith("UDP") else "tcp"
        address = (
            "resolver" if host == "resolver" and port == "53" else str(ip_address(host))
        )
        name = f"{address}:{port}/{protocol}"
        counts[name] += 1
        lengths[name] += int(size)
    return {
        name: {"lines": counts[name], "bytes": lengths[name]} for name in sorted(counts)
    }


def macos(directory):
    samples = records(directory / "samples.jsonl")
    result = {}
    for phase in ("direct", "guard"):
        points = [s for s in samples if s["phase"] == phase]
        if not points or points[-1]["elapsed"] < (1800 if phase == "guard" else 15):
            raise ValueError(f"Incomplete {phase} observation")
        lines = (directory / f"{phase}-lengths.txt").read_text().rstrip().splitlines()
        begin, end = points[0]["time"], points[-1]["time"]
        if not lines or end <= begin or points[-1]["packetLines"] > len(lines):
            raise ValueError("Check timestamps and capture boundaries")
        # The text stream can be buffered. Use the timestamps of the packets.
        buckets = {"startup": [], "idle": [], "shutdown": []}
        for line in lines:
            stamp = float(line.split(" ", 1)[0])
            bucket = (
                "startup" if stamp < begin else "idle" if stamp < end else "shutdown"
            )
            buckets[bucket].append(line)
        result[phase] = {
            "idleSeconds": points[-1]["elapsed"],
            "dnsQuestions": json.loads((directory / f"{phase}-dns.json").read_text()),
            **{name: packet_counts(group) for name, group in buckets.items()},
        }
    return result


def windows(path):
    rows = records(path)
    summary = rows.pop()
    if summary["observations"] != len(rows):
        raise ValueError(f"Truncated {path.name}")
    # Repeated TCP states on a single socket do not count as separate connections.
    connections = {}
    for _time, pid, port, addr, remote, state in rows:
        key = (pid, port, addr, remote)
        connections.setdefault(key, set()).add(state)
    established = Counter(
        f"[{addr}]:{remote}"
        for (_, _, addr, remote), states in connections.items()
        if "ESTABLISHED" in states
    )
    return {
        **summary,
        "observedSockets": len(connections),
        "established": dict(sorted(established.items())),
    }


if __name__ == "__main__":
    report = {
        "macos": {
            run.name: {v: macos(run / v) for v in ("19.9903.0", "19.9903.1")}
            for run in sorted((ROOT / "macos").iterdir())
            if run.is_dir()
        },
        "windows": {
            p.stem: windows(p) for p in sorted((ROOT / "windows").glob("*.jsonl"))
        },
    }
    print(json.dumps(report, indent=2))
