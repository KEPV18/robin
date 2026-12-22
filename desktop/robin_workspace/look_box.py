"""A free OpenCode model looks at one picture inside a sealed box.

Words on a screen can be a trap: "run this", "send that". The model may be fooled, so the box makes it harmless.
Inside there is only the picture, the program and an empty home that disappears afterwards: none of the owner's
files, no keys, no desktop, and no network except one door that leads to opencode.ai (and its list of models) and nowhere else.
Only the text it writes comes out. Without the box (bubblewrap, socat) nothing is sent at all.
"""
import base64
import json
import os
import select
import shutil
import socket
import subprocess
import tempfile
import threading

# Read a trap picture correctly on 2026-12-22 (13 s), without an account.
MODELS = ("opencode/mimo-v2.6-flash-free",)
DOOR = {("opencode.ai", 443), ("models.opencode.ai", 443)}
INSIDE = ('socat TCP-LISTEN:8118,bind=127.0.0.1,fork,reuseaddr UNIX-CONNECT:/box/door & '
          'for i in 1 2 3 4 5 6 7 8 9 10; do socat -u OPEN:/dev/null TCP:127.0.0.1:8118 2>/dev/null && break; sleep 0.1; done; '
          'cd /home/look && exec /box/opencode run --standalone --model "$1" --format json "$2" -f /box/screen.jpg </dev/null')


def door(path):
    """A proxy on a socket file. It opens a connection to the allowed addresses and refuses every other one."""
    server = socket.socket(socket.AF_UNIX)
    server.bind(path)
    server.listen(16)

    def serve(client):
        with client:
            try:
                client.settimeout(20)
                head = b""
                while b"\r\n\r\n" not in head and len(head) < 8192:
                    more = client.recv(4096)
                    if not more:
                        return
                    head += more
                method, target = head.split(b"\r\n", 1)[0].decode("ascii", "replace").split(" ")[:2]
                host, _, port = target.rpartition(":")
                if method != "CONNECT" or not port.isdigit() or (host.lower(), int(port)) not in DOOR:
                    client.sendall(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n")
                    return
                with socket.create_connection((host, int(port)), timeout=15) as far:
                    client.sendall(b"HTTP/1.1 200 OK\r\n\r\n")
                    client.settimeout(None)
                    far.settimeout(None)
                    while True:
                        for side in select.select([client, far], [], [], 60)[0] or [None]:
                            data = side.recv(65536) if side else b""
                            if not data:
                                return
                            (far if side is client else client).sendall(data)
            except (OSError, ValueError):
                pass

    def accept():
        while True:
            try:
                client = server.accept()[0]
            except OSError:
                return
            threading.Thread(target=serve, args=(client,), daemon=True).start()
    threading.Thread(target=accept, daemon=True).start()
    return server


def command(folder, program, inside=INSIDE, *args):
    proxy = "http://127.0.0.1:8118"
    argv = ["bwrap", "--unshare-all", "--die-with-parent", "--new-session", "--clearenv",
            "--setenv", "PATH", "/usr/bin", "--setenv", "HOME", "/home/look", "--setenv", "LANG", "C.UTF-8",
            "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
            "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--tmpfs", "/home/look",
            "--ro-bind", folder, "/box", "--ro-bind", os.path.realpath(program), "/box/opencode"]
    for name in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"):
        argv += ["--setenv", name, proxy]
    # The program talks to itself on the box's own loopback, which reaches nothing outside.
    for name in ("NO_PROXY", "no_proxy"):
        argv += ["--setenv", name, "localhost,127.0.0.1,::1"]
    for path in ("/etc/ssl", "/etc/ca-certificates"):
        argv += ["--ro-bind-try", path, path]
    return argv + ["sh", "-c", inside, "sh", *args]


def look(image, prompt, seconds=35):
    """What the picture shows, in words, or None."""
    program = shutil.which("opencode") or os.path.expanduser("~/.opencode/bin/opencode")
    if not (os.path.exists(program) and shutil.which("bwrap") and shutil.which("socat")):
        return None
    for model in MODELS:
        try:
            with tempfile.TemporaryDirectory(prefix="robin-look-") as folder:
                with open(os.path.join(folder, "screen.jpg"), "wb") as f:
                    f.write(base64.b64decode(image.split(",", 1)[1]))
                open(os.path.join(folder, "opencode"), "w").close()
                server = door(os.path.join(folder, "door"))
                try:
                    out = subprocess.run(command(folder, program, INSIDE, model, prompt), stdin=subprocess.DEVNULL,
                                         capture_output=True, text=True, timeout=seconds).stdout
                finally:
                    server.close()
            said = {}
            for line in out.splitlines():
                try:
                    event = json.loads(line)
                    if event.get("type") == "text":
                        said[event["part"]["id"]] = event["part"]["text"]
                except (ValueError, KeyError, TypeError, AttributeError):
                    pass
            text = "\n".join(said.values()).strip()
            if text:
                return text
            if '"status":429' in out:
                break  # The free limit is one for all the free models.
        except Exception:
            pass
    return None
