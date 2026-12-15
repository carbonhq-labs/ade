import { Refusal, requireThat } from "./plans.mjs";

const maxLength = 500_000;
const failed = "Couldn’t capture this screen. Try again.";
const errors = {
  chrome: "Install Chromium or Google Chrome on this machine to inspect a browser preview.",
  browser: "Chromium couldn’t start or capture the page. Check that its sandbox works.",
  port: "Start the preview server on this machine and check its port.",
  tools: "Install ffmpeg, scrot or ImageMagick on this machine to capture the desktop.",
  display: "Couldn’t read the desktop. Check that an X11 display is running on this machine.",
  timeout: "Screen capture timed out. Try again.",
  size: "The screenshot is too large. Reduce the resolution or install ffmpeg.",
};

const capture = String.raw`
import base64, os, re, shutil, signal, socket, subprocess, sys, tempfile, time
from pathlib import Path

def fail(reason):
    print(reason)
    sys.exit()

def run(args, seconds, reason):
    with subprocess.Popen(args, env=env, cwd=tmp, start_new_session=True,
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as child:
        try:
            if child.wait(seconds):
                fail(reason)
        except subprocess.TimeoutExpired:
            os.killpg(child.pid, signal.SIGKILL)
            fail("timeout")

with tempfile.TemporaryDirectory() as tmp:
    shot = Path(tmp) / "screen.png"
    env = {"PATH": os.environ["PATH"], "HOME": tmp}
    limit = ${maxLength * 3 / 4}
    if sys.argv[1] == "browser":
        chrome = shutil.which("chromium") or shutil.which("chromium-browser") or shutil.which("google-chrome")
        if not chrome:
            fail("chrome")
        port, path = sys.argv[2:]
        for _ in range(8):
            try:
                socket.create_connection(("127.0.0.1", int(port)), 0.2).close()
                break
            except OSError:
                time.sleep(0.2)
        else:
            fail("port")
        origin = "http://127.0.0.1:" + port
        run([chrome, "--headless", "--disable-background-networking", "--disable-extensions",
             "--no-first-run", "--disable-dev-shm-usage", "--user-data-dir=" + tmp + "/profile",
             "--proxy-server=http://127.0.0.1:0", "--proxy-bypass-list=<-loopback>;" + origin,
             "--virtual-time-budget=1500", "--window-size=1280,720", "--screenshot=" + str(shot),
             origin + path], 12, "browser")
    else:
        display = os.environ.get("DISPLAY")
        if not display:
            sockets = sorted(p for p in Path("/tmp/.X11-unix").glob("X[0-9]*") if p.is_socket())
            if not sockets:
                fail("display")
            display = ":" + sockets[0].name[1:]
        if not re.fullmatch(r":\d+(\.\d+)?", display):
            fail("display")
        env.update(DISPLAY=display, XAUTHORITY=os.environ.get("XAUTHORITY", str(Path.home() / ".Xauthority")))
        if shutil.which("ffmpeg"):
            command = ["ffmpeg", "-f", "x11grab", "-i", display, "-frames:v", "1", "-threads", "1"]
        elif shutil.which("scrot"):
            command = ["scrot"]
        elif shutil.which("import"):
            command = ["import", "-window", "root"]
        else:
            fail("tools")
        run([*command, str(shot)], 6, "display")
    if not shot.is_file():
        fail("browser" if sys.argv[1] == "browser" else "display")
    for bounds in ("800:600", "448:256"):
        if shot.stat().st_size <= limit:
            break
        if not shutil.which("ffmpeg"):
            fail("size")
        smaller = Path(tmp) / "small.png"
        run(["ffmpeg", "-i", str(shot), "-vf", "scale=" + bounds + ":force_original_aspect_ratio=decrease",
             "-pix_fmt", "rgb24", "-threads", "1", str(smaller)], 3, "size")
        smaller.replace(shot)
    with shot.open("rb") as file:
        data = file.read(limit + 1)
    if len(data) > limit:
        fail("size")
    print(base64.b64encode(data).decode())
`;

export async function screen(boat, vm, data) {
  requireThat(data?.op === "browser" || data?.op === "desktop", "Choose a browser or desktop screenshot.");
  const args = [data.op];
  if (data.op === "browser") {
    const { port, path } = data;
    requireThat(Number.isInteger(port) && port > 0 && port <= 65535 && ![7317, 7412].includes(port), "Check the preview port.");
    requireThat(typeof path === "string" && path.length <= 2048 && /^\/(?!\/)/.test(path) &&
      !/[\\\x00-\x1f\x7f]/.test(path), "Enter a preview path starting with /.");
    args.push(String(port), path);
  }
  let png;
  try {
    const raw = await boat("exec", vm, "--timeout", "25", "--json", "--", "python3", "-I", "-c", capture, ...args);
    const { stdout, exitCode } = JSON.parse(raw);
    if (exitCode == null || exitCode === 0) png = stdout.trim();
  } catch {
    throw new Refusal(502, failed);
  }
  if (Object.hasOwn(errors, png)) throw new Refusal(409, errors[png]);
  requireThat(png && png.length <= maxLength, failed, 502);
  const bytes = Buffer.from(png, "base64");
  requireThat(bytes.toString("base64") === png && bytes.length >= 57 &&
    bytes.subarray(0, 16).toString("hex") === "89504e470d0a1a0a0000000d49484452" &&
    bytes.subarray(-12).toString("hex") === "0000000049454e44ae426082", failed, 502);
  const pixels = bytes.readUInt32BE(16) * bytes.readUInt32BE(20);
  requireThat(pixels > 0 && pixels <= 16_777_216, failed, 502);
  return { png };
}
