"""Exercise the packaged CLI, webview, companion and embedded Chromium on X11."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import runpy
import socket
import subprocess
import sys
import tempfile
import threading
import time
import uuid

server = runpy.run_path(str(Path(__file__).with_name("test-server.py")))


class Page(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(b"""<button onclick="this.textContent='Done'">Click</button>""")


def companion(home, command):
    with socket.socket(socket.AF_UNIX) as control:
        control.settimeout(3)
        control.connect(str(home / "island.sock"))
        control.sendall(command)
        assert control.recv(2) == b"ok"


def check_chromium_sandbox(pid):
    pending = [pid]
    while pending:
        process = Path("/proc") / str(pending.pop())
        try:
            args = (process / "cmdline").read_bytes().split(b"\0")
            # CEF's forked children may retain the zygote's argv.
            if b"--type=renderer" in args or b"--type=zygote" in args:
                assert b"--no-sandbox" not in args
                status = (process / "status").read_text().splitlines()
                if "Seccomp:\t2" in status and "NoNewPrivs:\t1" in status:
                    return
            for children in process.glob("task/*/children"):
                pending.extend(children.read_text().split())
        except (ProcessLookupError, FileNotFoundError):
            continue
    raise AssertionError("No sandboxed Chromium child process found")


def smoke(desktop, cli, path, url):
    home = path / ".carbon"
    env = dict(os.environ, HOME=str(path), CARBON_HOME=str(home), CARBON_NO_ANALYTICS="1",
               XDG_CONFIG_HOME=str(path / ".config"), XDG_CACHE_HOME=str(path / ".cache"),
               XDG_DATA_HOME=str(path / ".local/share"))
    # Mesa can still write shaders while the test removes its disposable profile.
    env["MESA_SHADER_CACHE_DISABLE"] = "true"
    env.pop("CARBON_SESSION_ID", None)
    env.pop("CARBON_ENDPOINT", None)
    model = os.environ.get("CARBON_TEST_CANARY")
    if model:
        (home / "models").mkdir(parents=True)
        (home / "models/canary-180m-flash.gguf").symlink_to(Path(model).resolve(strict=True))
        (home / "settings.json").write_text(json.dumps({
            "transcription": {"model": "canary-180m-flash", "muteWhileRecording": False}
        }))
        source = os.environ["CARBON_TEST_SINK"] + ".monitor"
        (path / ".asoundrc").write_text(
            f'pcm.!default {{ type pulse device "{source}" }}\nctl.!default {{ type pulse }}\n'
        )
        env["PULSE_SOURCE"] = source
        env["PULSE_SERVER"] = os.environ["PULSE_SERVER"]
    log = path / "desktop.log"
    with log.open("w") as stream, subprocess.Popen([desktop], env=env, stderr=stream) as app:
        try:
            deadline = time.monotonic() + 40
            while True:
                try:
                    companion(home, b"ping")
                    break
                except (FileNotFoundError, ConnectionRefusedError):
                    pass
                assert app.poll() is None and time.monotonic() < deadline, "Island did not start"
                time.sleep(.1)
            companion(home, b"toggle")
            env.update(CARBON_SESSION_ID=str(uuid.uuid4()), CARBON_ENDPOINT=str(home / "carbon.sock"))

            def browser(*args):
                return subprocess.check_output([cli, "browser", *args], env=env, text=True, timeout=40)

            browser("open", url)
            assert "cef: initialized" in log.read_text()
            assert 'button "Click"' in browser("snapshot")
            check_chromium_sandbox(app.pid)
            browser("click", "@e1")
            assert 'button "Done"' in browser("snapshot")
            browser("tab", "close")
            assert app.poll() is None
            before, pid = server["connect"](home)
            if model:
                before.settimeout(90)
                assert server["call"](before, "start_transcription") is None
                time.sleep(2)
                speech = subprocess.check_output([
                    "espeak-ng", "--stdout", "-v", "en-us", "-s", "135",
                    "Please open the window. I am testing the microphone. The weather is sunny today.",
                ])
                subprocess.run(["paplay", "--device", os.environ["CARBON_TEST_SINK"]],
                               input=speech, check=True)
                time.sleep(2)
                result = server["call"](before, "stop_transcription")
                assert result["kind"] == "text", result
                words = set(re.findall(r"[a-z]+", result["value"].lower()))
                assert len(words & {"window", "microphone", "weather"}) >= 2, result
                print(result)
            before.close()
            app.terminate()
            app.wait(timeout=10)
            after, same = server["connect"](home)
            assert pid == same and server["call"](after, "list_projects") == []
            after.close()
        finally:
            print(log.read_text(), file=sys.stderr)
            if app.poll() is None:
                app.terminate()
            try:
                companion(home, b"quit")
            except OSError:
                pass
            if (home / "serve-port").exists():
                ws, _ = server["connect"](home)
                server["call"](ws, "stop_desktop_server")
                ws.close()
                time.sleep(.6)


if __name__ == "__main__":
    with ThreadingHTTPServer(("127.0.0.1", 0), Page) as page, tempfile.TemporaryDirectory() as path:
        threading.Thread(target=page.serve_forever, daemon=True).start()
        smoke(sys.argv[1], sys.argv[2], Path(path), f"http://127.0.0.1:{page.server_port}/")
