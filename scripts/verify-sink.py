"""Exercise the HTTPS sink with an isolated CA trusted only by this test client."""

import hashlib
import http.client
import json
import os
import shutil
import socket
import ssl
import subprocess
import tempfile
import time
from pathlib import Path


def main():
    directory = Path.home() / ".tengubox"
    directory.mkdir(exist_ok=True)
    command = shutil.which("mitmdump")
    if not command:
        raise SystemExit("Install mitmproxy for this opt-in check")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    addon = Path(__file__).resolve().parents[1] / "packages/netguard/desktop_sink.py"
    with tempfile.TemporaryDirectory(dir=directory) as home:
        args = [
            command,
            "-q",
            "--listen-host",
            "127.0.0.1",
            "--listen-port",
            str(port),
            "--set",
            "confdir=" + home,
            "--set",
            "connection_strategy=lazy",
            "--set",
            "upstream_cert=false",
            "-s",
            str(addon),
        ]
        server = subprocess.Popen(
            args, env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1"}
        )
        try:
            ca = Path(home) / "mitmproxy-ca-cert.pem"
            for _ in range(100):
                if server.poll() is not None:
                    raise RuntimeError("Proxy failed before the test")
                if ca.exists():
                    try:
                        with socket.create_connection(("127.0.0.1", port), timeout=0.5):
                            break
                    except OSError:
                        pass
                time.sleep(0.2)
            context = ssl.create_default_context(cafile=str(ca))
            data = b'{"ping":1}'
            for path in ("/v1/logs", "/v1/metrics", "/v1/traces"):
                client = http.client.HTTPSConnection(
                    "127.0.0.1", port, context=context, timeout=8
                )
                client.set_tunnel("telemetry.invalid", 443)
                client.request("POST", path, data, {"Content-Type": "application/json"})
                result = client.getresponse()
                length = len(result.read())
                print(
                    json.dumps(
                        {
                            "host": "telemetry.invalid",
                            "path": path,
                            "method": "POST",
                            "requestBytes": len(data),
                            "sha256": hashlib.sha256(data).hexdigest(),
                            "status": result.status,
                            "responseBytes": length,
                        }
                    )
                )
                client.close()
                if result.status != 204 or length:
                    raise RuntimeError("Unexpected response from sink")
        finally:
            server.terminate()
            server.wait(timeout=10)


if __name__ == "__main__":
    main()
