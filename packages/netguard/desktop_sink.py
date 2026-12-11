"""Optional mitmdump addon. Run only on a dedicated local test proxy."""

import json
from pathlib import Path

from mitmproxy import http

ALLOWED = frozenset(
    json.loads(Path(__file__).with_name("desktop-hosts.json").read_text())
)


def request(flow: http.HTTPFlow) -> None:
    req = flow.request
    host = req.host.lower().rstrip(".")
    if host not in ALLOWED or req.port != 443 or req.scheme != "https":
        flow.response = http.Response.make(204, b"", {"Cache-Control": "no-store"})
        flow.metadata["tengubox_sink"] = True
