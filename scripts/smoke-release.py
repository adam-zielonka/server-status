#!/usr/bin/env python3
"""Exercise a native release without production configs or persistent host data."""

import argparse
import base64
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import socket
import subprocess
import tempfile
import time
import urllib.error
import urllib.request


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("--validator", type=Path,
                        help="Node payload validator; receives private file paths")
    args = parser.parse_args()
    binary = args.binary.resolve()
    validator = args.validator.resolve() if args.validator else None
    # No host-derived telemetry leaves this mode-0700 temporary directory.
    with tempfile.TemporaryDirectory(prefix="server-status-release-") as directory:
        root = Path(directory)
        data = root / "data"
        data.mkdir(mode=0o700)
        snapshot, history = data / "telemetry.json", data / "history.ndjson"
        # Reserve an ephemeral loopback port; retrying startup failures is left
        # to the caller rather than terminating any other listener.
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        password = secrets.token_urlsafe(32)
        # A 6.x configuration file: 7.0 must read it unchanged.
        settings = {"version": 2,
                    "server": {"listen": f"127.0.0.1:{port}", "secret": secrets.token_hex(32),
                               "users": [{"name": "release-test", "password": password}]},
                    "collector": {"data_dir": str(data)},
                    "monitoring": {"cpu_capacity_cores": 1, "tailscale": False,
                                   "ports": {"hosts": ["127.0.0.1"],
                                             "services": [{"name": "Release test", "port": port}]}}}
        config = root / "config.json"
        config.write_text(json.dumps(settings)); config.chmod(0o600)
        # Settings saved by the 6.x dashboard: read until the first 7.0 save and
        # never modified, so the previous release can be put back.
        panel = data / "panel"
        panel.mkdir(mode=0o700)
        legacy_panel = panel / "monitoring.json"
        legacy_text = json.dumps({"version": 2, "monitoring": dict(
            settings["monitoring"], directories=[{"name": "Imported", "path": str(root)}])})
        legacy_panel.write_text(legacy_text); legacy_panel.chmod(0o600)

        # A 5.x snapshot left in the data directory: its retained history must be
        # imported once and observed samples must not change.
        at = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=2)).replace(microsecond=0)
        point = {"at": at.isoformat().replace("+00:00", "Z"), "cpu_percent": 25,
                 "cpu_capacity_cores": 1, "memory_percent": 30, "disk_percent": 40,
                 "directory_bytes": {"Example": 1024}}
        legacy = dict(point, cpu_usage_cores=.25)
        snapshot.write_text(json.dumps({"schema_version": 1, "enabled": True, "history": [legacy],
                                        "container": {"effective_cpu_cores": 1}}))

        def validate(path, kind):
            if validator:
                subprocess.run(["node", str(validator), str(path), kind], check=True, timeout=15)

        subprocess.run([str(binary), "config", "check", "--config", str(config)],
                       check=True, stdout=subprocess.DEVNULL, timeout=10)
        for run in range(3):
            subprocess.run([str(binary), "collect", "--config", str(config)],
                           check=True, stdout=subprocess.DEVNULL, timeout=60)
            lines = [json.loads(line) for line in history.read_text().splitlines()]
            assert lines[0] == point, "retained history changed"
            assert len(lines) == run + 2, "each collection must add exactly one sample"
            current = json.loads(snapshot.read_text())
            assert current["schema_version"] == 3 and "history" not in current
            assert current["modules"]["resources"] and not current["modules"]["tailscale"]
            assert current["tailscale"] is None, "a module that is off must not be measured"
            assert [d["name"] for d in current["directories"]] == ["Imported"], \
                "settings saved by 6.x must stay in use"
            assert (current["resources"]["cpu_percent"] is not None) == (run > 0), \
                "CPU must be averaged between runs and unknown on the first"
            assert snapshot.stat().st_mode & 0o777 == 0o640
            assert history.stat().st_mode & 0o777 == 0o640
            assert (data / "state.json").stat().st_mode & 0o777 == 0o600
            validate(snapshot, "telemetry")
            time.sleep(1)  # Avoid duplicate second-resolution sample times.
        print("Collector upgrade import, repeated collection and history: passed")

        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        base = f"http://127.0.0.1:{port}"

        def request(path, authorization=None, method="GET", body=None, headers=None):
            req = urllib.request.Request(base + path, method=method,
                                         data=json.dumps(body).encode() if body is not None else None)
            if authorization:
                req.add_header("Authorization", authorization)
            if body is not None:
                req.add_header("Content-Type", "application/json")
            for name, value in (headers or {}).items():
                req.add_header(name, value)
            try:
                with opener.open(req, timeout=10) as response:
                    return response.status, response.headers, response.read()
            except urllib.error.HTTPError as error:
                return error.code, error.headers, error.read()

        process = subprocess.Popen([str(binary), "serve", "--config", str(config)],
                                   cwd=root, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            for _ in range(100):
                assert process.poll() is None, "candidate exited during startup"
                try:
                    status, _, body = request("/")
                    if status == 200: break
                except (urllib.error.URLError, ConnectionError):
                    pass
                time.sleep(.1)
            else:
                raise AssertionError("candidate did not become ready")
            assert b'<div id="root">' in body
            asset = re.search(rb'src="\.?(/assets/[^\"]+\.js)"', body).group(1).decode()
            status, headers, _ = request(asset)
            assert status == 200 and "immutable" in headers.get("Cache-Control", "")
            assert request("/api/ok")[0] == 401
            assert request("/api/vhosts")[0] == 404
            basic = base64.b64encode(f"release-test:{password}".encode()).decode()
            status, _, body = request("/api/auth", "Basic " + basic)
            assert status == 200
            token = json.loads(body)["data"]["token"]
            claims = json.loads(base64.urlsafe_b64decode(token.split(".")[1] + "=="))
            assert claims["exp"] > time.time()
            bearer = "Bearer " + token
            for endpoint in ["ok", "system", "memory", "load-average", "file-system", "net",
                             "services", "telemetry", "history", "settings"]:
                status, _, body = request("/api/" + endpoint, bearer)
                assert status == 200 and "data" in json.loads(body), "authenticated endpoint failed: " + endpoint
            assert request("/api/config", bearer)[0] == 404
            for endpoint in ["history", "settings"]:
                path = root / ("payload-" + endpoint + ".json")
                path.write_text(json.dumps(json.loads(request("/api/" + endpoint, bearer)[2])["data"]))
                validate(path, endpoint)
            # Unchanged data is not sent again; compressed transfer is available.
            status, headers, _ = request("/api/telemetry", bearer)
            assert request("/api/telemetry", bearer, headers={"If-None-Match": headers["ETag"]})[0] == 304
            assert request("/api/telemetry", bearer, headers={"Accept-Encoding": "gzip"})[1]["Content-Encoding"] == "gzip"
            # Settings changed in the dashboard are used by the next collection.
            def settings_request(method="GET", body=None, authorization=bearer):
                status, _, raw = request("/api/settings", authorization, method, body)
                return status, json.loads(raw).get("data")

            status, state = settings_request()
            assert state["editable"] and state["overrides"] == ["directories"], "6.x settings were not imported"
            assert state["values"]["modules"]["software"] and not state["values"]["modules"]["tailscale"]
            status, state = settings_request("PATCH", {"set": {
                "directories": [{"name": "Release test", "path": str(root)}],
                "modules.software": False, "modules.ports": False, "alerts.disk_percent": 70}})
            assert status == 200, "settings were not saved"
            assert state["overrides"] == ["alerts.disk_percent", "directories", "modules.ports", "modules.software"]
            assert (panel / "settings.json").stat().st_mode & 0o777 == 0o600
            assert legacy_panel.read_text() == legacy_text, "6.x settings file was modified"
            path = root / "payload-settings-changed.json"
            path.write_text(json.dumps(state)); validate(path, "settings")
            # A module that is off is no longer served or measured.
            assert request("/api/services", bearer)[0] == 404
            assert request("/api/net", bearer)[0] == 200
            assert settings_request("PATCH", {"set": {"alerts.disk_percent": 0}})[0] == 400
            assert settings_request("PATCH", {"set": {"server.listen": "0.0.0.0:1"}})[0] == 400
            assert settings_request("PATCH", {"set": {"modules.software": True}}, None)[0] == 401
            subprocess.run([str(binary), "collect", "--config", str(config)],
                           check=True, stdout=subprocess.DEVNULL, timeout=60)
            current = json.loads(snapshot.read_text())
            assert [d["name"] for d in current["directories"]] == ["Release test"] and not current["config_error"]
            assert current["software"] is None and not current["modules"]["software"]
            assert current["resources"] is not None and not current["modules"]["ports"]
            validate(snapshot, "telemetry")
            status, state = settings_request("PATCH", {"reset": ["modules.ports"]})
            assert status == 200 and "modules.ports" not in state["overrides"]
            assert request("/api/services", bearer)[0] == 200
            status, state = settings_request("DELETE")
            assert status == 200 and state["overrides"] == [] and state["values"]["directories"] == []
            assert legacy_panel.read_text() == legacy_text, "6.x settings file was modified"
        finally:
            process.terminate()
            try:
                process.wait(timeout=12)
            except subprocess.TimeoutExpired:
                process.kill(); process.wait()
                raise AssertionError("graceful shutdown timed out")
        assert process.returncode == 0, "shutdown failed"
        print("Embedded assets, authenticated API, settings, modules, expiry, denial and shutdown: passed")
    print("Native artifact SHA-256:", hashlib.sha256(binary.read_bytes()).hexdigest())


if __name__ == "__main__":
    main()
