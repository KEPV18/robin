"""Install the native model programs privately, without npm or cmd.exe shims."""
import base64
import hashlib
import os
import time
from pathlib import Path
import shutil
import sys
import tarfile
import tempfile
import urllib.request
import zipfile

GIT = "https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/MinGit-2.56.1.2-64-bit.zip"
GIT_SHA = "e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28"


def install_git(root):
    """The Hermes file tools require real bash even when Git is missing or WSL is disabled."""
    target = root / "git-2.56.1.2"
    if (target / "usr/bin/bash.exe").is_file() and (target / "cmd/git.exe").is_file():
        return
    cache = Path(os.environ["ROBIN_PACKAGE_CACHE"]) / "mingit.zip" if os.environ.get("ROBIN_PACKAGE_CACHE") else None
    with tempfile.TemporaryDirectory(dir=root) as temp:
        archive = cache if cache and cache.is_file() else Path(temp)/"mingit.zip"
        if not archive.exists():
            for attempt in range(3):
                try:
                    with urllib.request.urlopen(GIT, timeout=180) as source, archive.open("wb") as output:
                        shutil.copyfileobj(source, output)
                    if archive.stat().st_size != 52686313:
                        raise OSError("Incomplete Git for Windows download")
                    break
                except OSError:
                    if attempt == 2:
                        raise
                    time.sleep(2**attempt)
        with archive.open("rb") as source:
            if hashlib.file_digest(source, "sha256").hexdigest() != GIT_SHA:
                raise ValueError("Git for Windows checksum mismatch")
        folder = Path(temp)/"unpacked"
        with zipfile.ZipFile(archive) as package:
            package.extractall(folder)
        # MinGit ships GNU bash as sh.exe. Its name affects POSIX mode and nested shell scripts.
        shutil.copyfile(folder/"usr/bin/sh.exe", folder/"usr/bin/bash.exe")
        if target.exists():
            target.rename(root / ("git-incomplete-" + str(time.time_ns())))
        folder.rename(target)

PACKAGES = {
    "opencode": (
        "opencode-windows-x64-baseline/-/opencode-windows-x64-baseline-1.19.6.tgz",
        "oUE9xI2iSucbdg4agPyQZeEpR3Ma06I2cchvWi6tUujSFAiLj4WjkYfMSxNRjIwOkVhDQ3Sh840bweMzRTExNg==",
        "package",
    ),
    "codex": (
        "@openai/codex/-/codex-0.180.0-win32-x64.tgz",
        "d2lvL89PG2IqUOoF66EeGOUP9swhXcXDrjcEUqf0oEwa6jUWbGGpi6pnZWugr4UsqsHNcPgMlA5JnHINRH6g0Q==",
        "package/vendor/x86_64-pc-windows-msvc",
    ),
}


def install(name, root):
    if name == 'git':
        return install_git(root)
    url, checksum, folder = PACKAGES[name]
    target = root / name
    if (target / "bin" / (name + ".exe")).is_file():
        return
    with tempfile.TemporaryDirectory(dir=root) as temp:
        archive = Path(temp) / "package.tgz"
        cache = os.environ.get("ROBIN_PACKAGE_CACHE")
        cached = Path(cache) / (name + ".tgz") if cache else None
        if cached and cached.is_file():
            archive = cached
        else:
            for attempt in range(3):
                try:
                    with urllib.request.urlopen("https://registry.npmjs.org/" + url, timeout=240) as source, archive.open("wb") as output:
                        shutil.copyfileobj(source, output)
                        if source.headers.get("Content-Length") and int(source.headers["Content-Length"]) != output.tell():
                            raise OSError("Incomplete package")
                    break
                except OSError:
                    if attempt == 2:
                        raise
                    time.sleep(2**attempt)
        with archive.open("rb") as source:
            if hashlib.file_digest(source, "sha512").digest() != base64.b64decode(checksum):
                raise ValueError(f"Invalid download for {name}")
        with tarfile.open(archive) as package:
            package.extractall(temp, filter="data")
        (Path(temp) / folder).rename(target)


if __name__ == "__main__":
    install(sys.argv[1], Path(sys.argv[2]))
