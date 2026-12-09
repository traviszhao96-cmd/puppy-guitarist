"""Serve Solo Lab, expose a single on-demand audio capture, and resolve tracks.

Three endpoints, all on loopback and all gated on the same trust check:

  GET  /api/solo-audio/status        is the capture helper built
  POST /api/solo-audio/netease       one 15 second capture of NetEase's audio
  GET  /api/track/now                what the player UI says is playing
  GET  /api/track/resolve?title=..    the library match for that identity

The track endpoints exist so a song change costs one UI read plus one library
query. Sampling audio is the fallback, not the default: a capture window is 15
seconds of waiting before anything can be shown.
"""

import argparse
import json
import select
import subprocess
import threading
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from time import monotonic
from urllib.parse import parse_qs, unquote, urlsplit


ROOT = Path(__file__).resolve().parent.parent
CAPTURE = ROOT / "dist/Puppy Guitarist Audio Capture.app/Contents/MacOS/SoloAudioCapture"
RESOLVER = ROOT / "native/track-resolve.py"
PROBE_CANDIDATES = (
    ROOT / "dist/Puppy Guitarist Track Probe.app/Contents/MacOS/TrackProbe",
)
CAPTURE_LOCK = threading.Lock()
PROBE_LOCK = threading.Lock()
PUBLIC_ROOT_FILES = {
    "index.html", "guitar.js", "renderer.js", "spec.js", "preview.js", "strap-editor.html", "strap-preview.js",
    "solo-lab.html", "solo-lab.js", "solo-track.js", "solo-engine.js", "solo-phrases.js", "solo-tone.js",
    "solo-analysis-worker.js", "solo-now.js", "solo-keys.js",
    "solo-chroma.js", "solo-capture.js", "solo-identify.js",
}


def probe_path():
    for path in PROBE_CANDIDATES:
        if path.is_file():
            return path
    return None


class SoloLabHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def valid_host(self):
        port = self.server.server_port
        return self.headers.get("Host") in {f"127.0.0.1:{port}", f"localhost:{port}"}

    def json_reply(self, status, payload):
        data = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if not self.valid_host():
            self.send_error(HTTPStatus.FORBIDDEN)
            return
        path = urlsplit(self.path).path
        if path == "/api/solo-audio/status":
            self.json_reply(HTTPStatus.OK, {"available": CAPTURE.is_file()})
        elif path == "/api/track/now":
            self.reply_now()
        elif path == "/api/track/resolve":
            self.reply_resolve()
        else:
            super().do_GET()

    def reply_now(self):
        """One Accessibility snapshot of the player's now-playing strip."""
        probe = probe_path()
        if probe is None:
            self.json_reply(HTTPStatus.SERVICE_UNAVAILABLE, {"state": "probe-missing"})
            return
        if not PROBE_LOCK.acquire(blocking=False):
            self.json_reply(HTTPStatus.CONFLICT, {"state": "probe-busy"})
            return
        try:
            completed = subprocess.run([str(probe)], capture_output=True, timeout=8, text=True)
        except subprocess.TimeoutExpired:
            self.json_reply(HTTPStatus.GATEWAY_TIMEOUT, {"state": "probe-timeout"})
            return
        finally:
            PROBE_LOCK.release()
        line = (completed.stdout or "").strip().splitlines()
        if not line:
            self.json_reply(HTTPStatus.OK, {"state": "probe-no-output"})
            return
        try:
            self.json_reply(HTTPStatus.OK, json.loads(line[-1]))
        except json.JSONDecodeError:
            self.json_reply(HTTPStatus.OK, {"state": "probe-garbled", "raw": line[-1][:200]})

    def reply_resolve(self):
        """Library match for a title/artist/duration triple read off the UI."""
        query = parse_qs(urlsplit(self.path).query)
        title = (query.get("title") or [""])[0].strip()
        artist = (query.get("artist") or [""])[0].strip()
        duration = (query.get("duration") or [""])[0].strip()
        if not title:
            self.json_reply(HTTPStatus.BAD_REQUEST, {"reason": "empty-title"})
            return
        command = ["python3", str(RESOLVER), title]
        if artist:
            command.append(artist)
        if duration:
            command.extend(["--duration", duration])
        # exact=1 means "the player picked this release by hand", so the resolver
        # must not normalise the version tag away.
        if (query.get("exact") or [""])[0] in ("1", "true", "yes"):
            command.append("--exact")
        try:
            completed = subprocess.run(command, capture_output=True, timeout=25, text=True)
        except subprocess.TimeoutExpired:
            self.json_reply(HTTPStatus.GATEWAY_TIMEOUT, {"reason": "resolve-timeout"})
            return
        if completed.returncode != 0:
            self.json_reply(HTTPStatus.BAD_GATEWAY, {"reason": "resolve-failed", "detail": completed.stderr[-400:]})
            return
        try:
            self.json_reply(HTTPStatus.OK, json.loads(completed.stdout))
        except json.JSONDecodeError:
            self.json_reply(HTTPStatus.BAD_GATEWAY, {"reason": "resolve-garbled"})

    def send_head(self):
        if not self.valid_host():
            self.send_error(HTTPStatus.FORBIDDEN)
            return None
        path = unquote(urlsplit(self.path).path).lstrip("/") or "index.html"
        requested = ROOT / path
        publicly_served = (path in PUBLIC_ROOT_FILES or path.startswith(("assets/", "tests/nam/"))
                           or path == "tests/solo-benchmark.html")
        if (not publicly_served or any(part.startswith(".") for part in Path(path).parts)
                or not requested.resolve().is_relative_to(ROOT) or not requested.is_file()):
            self.send_error(HTTPStatus.NOT_FOUND)
            return None
        if urlsplit(self.path).path == "/":
            self.path = "/index.html"
        return super().send_head()

    def do_POST(self):
        if self.path != "/api/solo-audio/netease":
            self.json_reply(HTTPStatus.NOT_FOUND, {"code": "unknown-route"})
            return
        trusted = (self.valid_host() and self.headers.get("Origin") == f"http://{self.headers['Host']}"
                   and self.headers.get("X-Puppy-Audio") == "1" and self.headers.get("Content-Length", "0") == "0")
        if not trusted:
            self.json_reply(HTTPStatus.FORBIDDEN, {"code": "untrusted-request"})
            return
        if not CAPTURE.is_file():
            self.json_reply(HTTPStatus.SERVICE_UNAVAILABLE, {"code": "bridge-unavailable"})
            return
        if not CAPTURE_LOCK.acquire(blocking=False):
            self.json_reply(HTTPStatus.CONFLICT, {"code": "capture-busy"})
            return
        query = parse_qs(urlsplit(self.path).query)
        # The fallback identifier asks for a short window: fingerprinting needs
        # a few seconds of harmony, not fifteen, and every second of capture is
        # a second the user is staring at a spinner.
        seconds = (query.get("seconds") or ["15"])[0]
        try:
            seconds = max(4, min(30, int(seconds)))
        except ValueError:
            seconds = 15
        try:
            self.stream_capture(seconds)
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            pass
        finally:
            CAPTURE_LOCK.release()

    def stream_capture(self, seconds=15):
        try:
            process = subprocess.Popen([CAPTURE, "capture", str(seconds)],
                                       stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        except OSError:
            self.json_reply(HTTPStatus.SERVICE_UNAVAILABLE, {"code": "bridge-unavailable"})
            return

        def emit(line):
            self.wfile.write(line)
            self.wfile.flush()

        self.connection.settimeout(5)
        completed = False
        try:
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.end_headers()
            deadline = monotonic() + seconds + 30
            line_buffer = bytearray()
            while monotonic() < deadline:
                readable, _, _ = select.select([process.stdout, self.connection], [], [], 0.5)
                if self.connection in readable:
                    return
                if process.stdout not in readable:
                    continue
                chunk = process.stdout.read1(65_536)
                if not chunk:
                    break
                line_buffer.extend(chunk)
                while (end := line_buffer.find(b"\n")) >= 0:
                    line = bytes(line_buffer[:end + 1])
                    del line_buffer[:end + 1]
                    emit(line)
                    if json.loads(line).get("type") in {"audio", "error"}:
                        completed = True
                        return
            code = "capture-timeout" if monotonic() >= deadline else "native-failure"
            emit(json.dumps({"type": "error", "code": code}).encode() + b"\n")
        finally:
            if completed:
                try:
                    process.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    pass
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
            process.stdout.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8769)
    args = parser.parse_args()
    with ThreadingHTTPServer(("127.0.0.1", args.port), SoloLabHandler) as server:
        print(f"Puppy Guitarist Solo Lab · http://127.0.0.1:{server.server_port}/solo-lab.html", flush=True)
        print(f"  capture  {'ready' if CAPTURE.is_file() else 'not built'}", flush=True)
        print(f"  probe    {probe_path() or 'missing'}", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()