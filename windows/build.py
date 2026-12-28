"""Build the Windows x64 distribution on Windows with Python 3.12+, Git and Rust."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import urllib.request
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
ELECTRON = ("https://github.com/electron/electron/releases/download/v43.10.1/electron-v43.10.1-win32-x64.zip",
            "ff9986831bf094c492caa2cfc34c0a8a769841f0973866f23f24388b8041c15a")
UV = ("https://files.pythonhosted.org/packages/dd/ef/ceeabf3631117f7354787d9fb1ffe943899e59ed4b887a696ed547e47e76/uv-0.13.9-py3-none-win_amd64.whl",
      "6a44b2ed8111d2f60d2b92627c5dccda3f7ed7570b18ce115e569cd68c28246b")
ENGINE = "3158e0779add50282a6fa69e16e4eb2a26a9a623"  # tools/fetch-engine.sh, v1.0.4
# Keep the source layout used by runtime-entry.py. No test data, other apps or Git histories.
ENGINE_FILES = [
    ":(top,glob)*.py", "uv.lock", "pyproject.toml", "LICENSE", "README.md", "SOUL.md", "cli-config.yaml.example",
    "acp_adapter", "agent", "approval", "bots", "browser", "cron", "gateway", "hermes_agent", "hermes_cli",
    "hermes_platform", "locales", "persistence", "plugins", "pm", "providers", "session_rules", "skills",
    "speech", "terminal_backends", "tools", "tui_gateway", "utils",
]


def fetch(file, artifact):
    url, digest = artifact
    if not file.exists():
        print("Downloading", file.name, flush=True)
        with urllib.request.urlopen(url, timeout=120) as response, file.open("wb") as target:
            shutil.copyfileobj(response, target)
    with file.open("rb") as source:
        if hashlib.file_digest(source, "sha256").hexdigest() != digest:
            raise RuntimeError(f"Checksum mismatch. Remove {file} and retry.")
    return ZipFile(file)


def verify_protection(runtime):
    # Do not inherit a developer PATH containing the VC runtime. Test the exact packaged executable.
    command = str(runtime / "robin-access.exe")
    env = {**os.environ, "PATH": str(Path(os.environ["SystemRoot"]) / "System32")}
    def run(flag, payload):
        return subprocess.run([command, flag], input=payload, capture_output=True, cwd=runtime,
                              timeout=20, env=env, check=True).stdout
    sample = b"Robin protection check"
    protected = run("--protect", sample)
    if not protected or sample in protected or run("--unprotect", protected) != sample:
        raise RuntimeError("Packaged Windows protection failed the clean PATH test.")


def rust_notices(native, runtime):
    data = subprocess.check_output(["cargo", "metadata", "--format-version", "1", "--locked", "--offline"],
                                   cwd=native)
    with (runtime / "robin-access-licenses.txt").open("w", encoding="utf-8") as notices:
        for package in json.loads(data)["packages"]:
            if not package["source"]:
                continue
            print(package["name"], package["version"], file=notices)
            folder = Path(package["manifest_path"]).parent
            for file in sorted(folder.iterdir()):
                if file.name.lower() in ("license", "license-mit", "license-apache", "license-unicode", "copying", "license.md", "license.txt"):
                    print(file.read_text(encoding="utf-8"), file=notices)


# A previously distributed engine can also be used for offline or slow connections.
STOCK = "32403a2f050e0b6c3575dbf16f428d9a20f687f7d4b2e5957bb06a6328e64f69"


def unpack_engine(stock, dest):
    with stock.open("rb") as src:
        if hashlib.file_digest(src, "sha256").hexdigest() != STOCK:
            raise RuntimeError("Expected the verified Windows beta.2 distribution")
    prefix = "Robin/resources/app/runtime/engine/"
    with ZipFile(stock) as archive:
        for name in archive.namelist():
            if name.startswith(prefix) and not name.endswith("/"):
                target = dest / name[len(prefix):]
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(archive.read(name))
    if hashlib.sha256((dest / "uv.lock").read_bytes()).hexdigest() != "d62b333e2f7dd30426cfe25f4d03edb3b9bca63253a48c00e68926c188af7494":
        raise RuntimeError("Unexpected engine lockfile")


def build(out, stock=None):
    native = ROOT / "windows/native"
    target = "x86_64-pc-windows-msvc"
    subprocess.run(["cargo", "build", "--locked", "--release", "--target", target,
                    "--target-dir", native / "target"], cwd=native, check=True)
    cache = out / "cache"
    cache.mkdir(parents=True, exist_ok=True)
    repo = cache / "engine"
    if not stock and not repo.exists():
        subprocess.run(["git", "clone", "--no-checkout", "--depth=1", "-b", "v1.0.4",
                        "https://github.com/NousResearch/hermes-agent.git", repo], check=True)
    if not stock and subprocess.check_output(["git", "-C", repo, "rev-parse", "HEAD"], text=True).strip() != ENGINE:
        raise RuntimeError("Unexpected engine revision")
    with tempfile.TemporaryDirectory(dir=out) as tmp:
        robin = Path(tmp) / "Robin"
        with fetch(cache / "electron.zip", ELECTRON) as electron:
            electron.extractall(robin)
        (robin / "electron.exe").rename(robin / "Robin.exe")
        (robin / "resources/default_app.asar").unlink()
        app = robin / "resources/app"
        runtime = app / "runtime"
        runtime.mkdir(parents=True)
        shutil.copyfile(native / "target" / target / "release/robin-access.exe", runtime / "robin-access.exe")
        shutil.copyfile(native / "target" / target / "release/robin_audio.dll", runtime / "robin_audio.dll")
        verify_protection(runtime)
        rust_notices(native, runtime)
        with fetch(cache / "uv.whl", UV) as uv:
            for name in uv.namelist():
                if name.endswith(("/uv.exe", "/LICENSE-MIT", "/LICENSE-APACHE")):
                    (runtime / Path(name).name).write_bytes(uv.read(name))

        if stock:
            unpack_engine(stock, runtime / "engine")
        else:
            archive = Path(tmp) / "engine.zip"
            subprocess.run(["git", "-C", repo, "archive", "--format=zip", "-o", archive, ENGINE,
                            "--", *ENGINE_FILES], check=True)
            with ZipFile(archive) as engine:
                engine.extractall(runtime / "engine")
        shutil.copyfile(ROOT / "tools/runtime-entry.py", runtime / "entry.py")
        # Only ship tracked application files. Never include local profiles, tokens, models or node_modules.
        paths = ["LICENSE", "NOTICE", "server.mjs", "SOUL.md", "lib", "public", "tools/init-profile.mjs",
                 "desktop/robin.png", "desktop/electron", "desktop/robin_workspace", "desktop/providers",
                 "windows/models.py", "windows/check_voice.py", "windows/setup.html"]
        tracked = subprocess.check_output(["git", "ls-files", "-z", "--", *paths], cwd=ROOT)
        for name in tracked.decode().split("\0"):
            if name and not name.endswith((".sh", "package-lock.json")):
                (app / name).parent.mkdir(parents=True, exist_ok=True)
                # Git for Windows can materialize the Codex symlink as a text file.
                source = "desktop/providers/opencode-cli/client.py" if name == "desktop/providers/codex-cli/base.py" else name
                shutil.copyfile(ROOT / source, app / name)
        version = json.loads((ROOT / "package.json").read_text())["version"]
        (app / "package.json").write_text(json.dumps(dict(name="robin", version=version,
            productName="Robin Agent", main="desktop/electron/main.cjs")))
        shutil.copyfile(ROOT / "windows/README.md", robin / "README.md")
        print("Packing Robin...", flush=True)
        return shutil.make_archive(str(out / "Robin-Windows-x64"), "zip", tmp, "Robin")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=ROOT / "dist")
    parser.add_argument("--engine-from", type=Path, help="Reuse the engine in the official Windows beta.2 ZIP")
    args = parser.parse_args()
    print(build(args.out.resolve(), args.engine_from))
