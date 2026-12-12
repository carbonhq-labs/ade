"""Exercise the packaged desktop's local server without touching the user's service."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

import websocket


def connect(home):
    port, _, pid, marker = (home / "serve-port").read_text().splitlines()
    assert marker == "desktop"
    token = (home / "serve-token").read_text().strip()
    ws = websocket.create_connection(f"ws://127.0.0.1:{port}", timeout=10, suppress_origin=True)
    ws.send(json.dumps({"v": 1, "token": token}))
    hello = json.loads(ws.recv())
    assert hello["os"] == "linux" and hello["dictation"]
    return ws, int(pid)


def call(ws, command):
    ws.send(json.dumps({"id": 1, "cmd": command, "args": {}}))
    while True:
        reply = json.loads(ws.recv())
        if reply.get("id") == 1:
            assert "ok" in reply, reply
            return reply["ok"]


def smoke(exe):
    with tempfile.TemporaryDirectory() as path:
        home = Path(path)
        env = dict(os.environ, HOME=path, CARBON_HOME=path, CARBON_NO_ANALYTICS="1")
        args = [exe, "--serve"]
        with subprocess.Popen(args, env=env) as server:
            try:
                deadline = time.monotonic() + 15
                while not (home / "serve-port").exists():
                    assert server.poll() is None and time.monotonic() < deadline
                    time.sleep(.05)
                first, pid = connect(home)
                assert call(first, "list_projects") == []
                first.close()
                assert subprocess.run(args, env=env, timeout=10).returncode != 0
                second, again = connect(home)
                assert again == pid and call(second, "list_projects") == []
                call(second, "stop_desktop_server")
                second.close()
                assert server.wait(timeout=10) == 0
            finally:
                if server.poll() is None:
                    server.terminate()


if __name__ == "__main__":
    smoke(sys.argv[1])
