"""Opt-in real Docker acceptance. Only creates/removes a unique test project.

Build first: docker build -t hamster-toolbox:local .
Run: python tests/docker-deployment-check.py --image hamster-toolbox:local
"""
import argparse
import base64
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
import uuid


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--docker", default="docker")
    parser.add_argument("--image", default="hamster-toolbox:local")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    project = "hamster-deploy-qa-" + uuid.uuid4().hex[:12]
    checks = []

    def docker(*command):
        p = subprocess.run([args.docker, *command], cwd=root, capture_output=True, encoding="utf-8", errors="replace", timeout=180)
        if p.returncode:
            raise RuntimeError("Docker command failed: " + " ".join(command[:3]) + "\n" + p.stderr[-3000:])
        return p.stdout

    with tempfile.TemporaryDirectory(prefix="hamster-deploy-qa-") as temp:
        override = Path(temp) / "compose.yaml"
        override.write_text('services:\n  toolbox:\n    image: ' + json.dumps(args.image) + '\n    pull_policy: never\n    ports: !override ["127.0.0.1:0:8790"]\n', encoding="utf-8")
        command = ["compose", "-p", project, "-f", str(root / "compose.yaml"), "-f", str(override)]

        def compose(*items):
            return docker(*command, *items)

        def wait(fn, label, seconds=60):
            end = time.monotonic() + seconds
            while time.monotonic() < end:
                try:
                    value = fn()
                    if value:
                        return value
                except (OSError, urllib.error.URLError):
                    pass
                time.sleep(.2)
            raise AssertionError("Timed out: " + label)

        base, token = "", ""
        # Explicitly bypass user HTTP proxies for isolated loopback acceptance.
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

        def http(path, data=None, headers=None, authenticated=True):
            h = {"Content-Type": "application/json"}
            if authenticated:
                h["X-Toolbox-Token"] = token
            h.update(headers or {})
            request = urllib.request.Request(base + path, data=None if data is None else json.dumps(data).encode(), headers=h)
            try:
                response = opener.open(request, timeout=20)
            except urllib.error.HTTPError as error:
                response = error
            with response:
                return response.status, response.read()

        def api(path, data=None, **kwargs):
            status, body = http("/api/" + path, {} if data is None else data, **kwargs)
            assert status == 200, (path, status, body.decode("utf-8", "replace")[:500])
            return json.loads(body)

        def reconnect():
            nonlocal base, token
            address = compose("port", "toolbox", "8790").strip()
            base = "http://" + address
            wait(lambda: http("/healthz", authenticated=False)[0] == 200, "health endpoint")
            text = compose("logs", "--no-color", "toolbox")
            matches = re.findall(r"http://127\.0\.0\.1:8790/\?session=([a-zA-Z0-9]+)", text)
            assert matches, "No local management URL in logs"
            token = matches[-1]

        try:
            compose("up", "-d", "--no-build")
            reconnect()
            cid = compose("ps", "-q", "toolbox").strip()
            info = json.loads(docker("inspect", cid))[0]
            assert info["Config"]["User"] == "10001:10001"
            host = info["HostConfig"]
            assert host["ReadonlyRootfs"] and not host["Privileged"] and "ALL" in host["CapDrop"]
            assert "no-new-privileges:true" in host["SecurityOpt"]
            assert not any(m["Destination"].endswith("docker.sock") for m in info["Mounts"])
            assert all(p["HostIp"] == "127.0.0.1" for p in info["NetworkSettings"]["Ports"]["8790/tcp"])
            duplicate = subprocess.run([args.docker, *command, "exec", "-T", "toolbox", "hamster-toolbox", "-container", "-no-open", "-port", "0", "-data", "/data"], cwd=root, capture_output=True, encoding="utf-8", errors="replace", timeout=15)
            assert duplicate.returncode != 0 and "数据目录" in duplicate.stderr, "second instance acquired the active data directory"
            assert http("/", authenticated=False)[0] == 403
            assert http("/api/defaults", {}, authenticated=False)[0] == 403
            assert http("/api/defaults", {}, headers={"Origin": "https://untrusted.example"})[0] == 403
            checks.append("Non-root, read-only rootfs, dropped capabilities, loopback-only port, no host socket, token and origin enforcement")
            checks.append("A second service instance cannot share the active data directory")
            defaults = api("defaults")
            for field in ["FFmpeg", "FFprobe", "Magick", "Exiftool", "SevenZip", "Font"]:
                assert defaults.get(field), "Missing container dependency: " + field
            setup = api("docker", {"Action": "setup-info", "HostID": "local"})
            assert not setup["CanInstall"] and not setup["CanStart"]
            compose("exec", "-T", "toolbox", "sh", "-ec", "mkdir -p /workspace/media/pictures /workspace/media/archive-root/sample; magick -size 128x128 gradient:red-blue /workspace/media/pictures/input.jpg; printf 'synthetic fixture only' > /workspace/media/archive-root/sample/hello.txt; ffmpeg -v error -f lavfi -i color=c=blue:s=160x120:d=0.2 -c:v libx264 /workspace/media/test.mp4; 7zz i >/dev/null; exiftool -ver >/dev/null")
            checks.append("Bundled image/video, metadata, archive and Chinese font dependencies available")
            for tool, directory, extra in [("image", "pictures", {"ImageFormats": ["jpg"], "Quality": 75}), ("archive", "archive-root", {})]:
                config = {**defaults, **extra, "Tool": tool, "Root": "/workspace/media/" + directory, "Output": "/workspace/media/" + tool + "-output"}
                headers = {"X-Toolbox-Tool": tool}
                api("plan", config, headers=headers)
                state = wait(lambda: (x if (x := api("state", headers=headers))["Status"] != "scanning" else None), tool + " preview")
                assert state["Status"] == "ready" and state.get("Actionable", 0) > 0, state
                api("execute", {"PlanID": state["PlanID"]}, headers=headers)
                state = wait(lambda: (x if (x := api("state", headers=headers))["Status"] != "running" else None), tool + " execution")
                assert state["Status"] == "finished" and not state.get("Error"), state
                assert state.get("Result", {}).get("Failed", 0) == 0, state
            checks.append("Actual HTTP preview-to-execution flow for image compression and archive creation")
            api("ui-settings", {"FontScale": 110})
            password = "synthetic-container-qa-passphrase"
            created = api("notes/create", {"Password": password, "NoExample": True})
            note_headers = {"X-Notes-Session": created["Session"]}
            note = api("notes/save", {"Note": {"Title": "Container recovery fixture", "Markdown": "Persisted synthetic note"}}, headers=note_headers)["Note"]
            attachment = base64.b64encode(b"SYNTHETIC-ATTACHMENT-RECOVERY").decode()
            note = api("notes/attachment-add", {"Note": note, "Name": "fixture.txt", "Content": attachment}, headers=note_headers)["Note"]
            backup = api("notes/export", headers=note_headers)["Backup"]
            previous = token
            compose("stop", "-t", "30")
            stopped = json.loads(docker("inspect", cid))[0]["State"]
            assert stopped["ExitCode"] == 0 and not stopped["OOMKilled"], stopped
            compose("start")
            reconnect()
            assert token != previous and http("/api/settings", {}, headers={"X-Toolbox-Token": previous})[0] == 403
            assert api("settings")["FontScale"] == 110
            assert api("notes/status")["Exists"]
            unlocked = api("notes/unlock", {"Password": password})
            assert unlocked["Notes"][0]["Markdown"] == "Persisted synthetic note"
            note_headers = {"X-Notes-Session": unlocked["Session"]}
            note = unlocked["Notes"][0]
            assert api("notes/attachment-read", {"Note": note, "AttachmentID": note["Attachments"][0]["ID"]}, headers=note_headers)["Content"] == attachment
            api("notes/save", {"Note": {**note, "Markdown": "Changed after backup"}}, headers=note_headers)
            bad_status, _ = http("/api/notes/restore", {"Backup": "bm90LWEtYmFja3Vw", "Password": password, "Confirm": True}, headers=note_headers)
            assert bad_status != 200 and api("notes/list", headers=note_headers)["Notes"][0]["Markdown"] == "Changed after backup"
            restored = api("notes/restore", {"Backup": backup, "Password": password, "Confirm": True}, headers=note_headers)
            assert restored["Notes"][0]["Markdown"] == "Persisted synthetic note"
            note_headers = {"X-Notes-Session": restored["Session"]}
            note = restored["Notes"][0]
            assert api("notes/attachment-read", {"Note": note, "AttachmentID": note["Attachments"][0]["ID"]}, headers=note_headers)["Content"] == attachment
            checks.append("Encrypted backup restores note content and attachments; corrupt backup preserves the current vault")
            compose("exec", "-T", "toolbox", "test", "-f", "/workspace/media/archive-root/sample/hello.txt")
            compose("exec", "-T", "toolbox", "hamster-toolbox", "-healthcheck", "-port", "8790")
            checks.append("SIGTERM exits cleanly; settings, encrypted notes and files persist; old owner token expires across restart")
            # Only this temporary test container is forcibly killed. Disable its
            # restart policy first so engine retries cannot race our assertions.
            docker("update", "--restart=no", cid)
            docker("kill", "--signal=KILL", cid)
            assert json.loads(docker("inspect", cid))[0]["State"]["ExitCode"] == 137
            compose("start")
            reconnect()
            recovered = api("notes/unlock", {"Password": password})
            assert recovered["Notes"][0]["Markdown"] == "Persisted synthetic note"
            assert api("settings")["FontScale"] == 110
            checks.append("Abrupt process death releases the OS data lock; restart reopens persisted settings and encrypted notes")
            print(json.dumps({"pass": True, "checks": checks}, ensure_ascii=False, indent=2))
        finally:
            compose("down", "--volumes", "--remove-orphans")
            assert not docker("ps", "-aq", "--filter", "label=com.docker.compose.project=" + project).strip()
            assert not docker("volume", "ls", "-q", "--filter", "label=com.docker.compose.project=" + project).strip()
            print("Cleaned isolated test containers, network and volumes: " + project)


if __name__ == "__main__":
    main()
