"""Stage a private, relocatable copy of the locally installed engine."""
import ast
import json
from pathlib import Path
import shutil
import subprocess
import sys

binary, install, entry = map(Path, sys.argv[1:])
if install.is_dir():
    sys.exit(0)

runtime_command = json.loads(subprocess.check_output([binary, "--print-runtime-command"], text=True))
python = Path(runtime_command[0])
site_output = subprocess.check_output([binary, "--run-module", "site"], text=True)
paths = ast.literal_eval(site_output.split("sys.path = ", 1)[1].split("\n]", 1)[0] + "\n]")
source = Path(paths[0])
packages = next(Path(item) for item in paths[1:] if item.endswith("/site-packages"))
venv = packages.parent.parent.parent
if not (source / "gateway/platforms/api_server_runs.py").exists() or not (venv / "pyvenv.cfg").exists():
    sys.exit("The installed agent runtime does not provide the required runs API and environment.")

stage = install.with_name(install.name + ".staging")
stage.mkdir(mode=0o700)
try:
    target_engine = stage / "engine"
    subprocess.run(["rsync", "-a", "--exclude=.git", "--exclude=.hermes",
                    "--exclude=__pycache__", "--exclude=/tests", "--exclude=/website",
                    "--exclude=.env", "--exclude=install-stamp.json",
                    str(source) + "/", str(target_engine) + "/"], check=True)
    tools = stage / "tools"
    tools.mkdir()
    python_root = python.parent.parent
    if python_root.parent.name == "tools":
        subprocess.run(["cp", "-a", "--reflink=auto", str(python_root.parent) + "/.", tools], check=True)
    else:
        sys.exit("A standalone Python distribution from the source installation is required.")
    subprocess.run(["cp", "-a", "--reflink=auto", venv, stage / "venv"], check=True)

    private_python = install / "tools" / python_root.name / "bin" / python.name
    target_bin = stage / "venv/bin"
    for executable in target_bin.iterdir():
        if executable.is_symlink() and executable.name.startswith("python"):
            executable.unlink()
            executable.symlink_to(Path("../../tools") / python_root.name / "bin" / python.name)
        elif executable.is_file() and not executable.is_symlink():
            content = executable.read_bytes()
            if content.startswith(b"#!") and str(venv).encode() in content.partition(b"\n")[0]:
                executable.write_bytes(content.replace(str(venv).encode(), str(install / "venv").encode(), 1))
    cfg = stage / "venv/pyvenv.cfg"
    lines = cfg.read_text().splitlines()
    values = {"home": str(private_python.parent), "executable": str(private_python)}
    cfg.write_text("\n".join(f"{k} = {v}" for k, v in values.items()) + "\n" +
                   "\n".join(line for line in lines if line.partition(" = ")[0] not in values) + "\n")
    for editable in (stage / "venv" / packages.relative_to(venv)).glob("__editable__*"):
        editable.unlink()
    (stage / "manifest.json").write_text(json.dumps({"repo": "engine", "store": "tools", "venv": "venv"}))
    shutil.copyfile(entry, stage / "entry.py")
    launcher = stage / "run"
    launcher.write_text('#!/bin/sh\nset -eu\nroot="$(cd "$(dirname "$0")" && pwd)"\n'
                        'exec "$root/venv/bin/python3" -I -u "$root/entry.py" "$@"\n')
    launcher.chmod(0o700)
    stage.rename(install)
except BaseException:
    shutil.rmtree(stage)
    raise
