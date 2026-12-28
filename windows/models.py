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
