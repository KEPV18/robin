"""Install the native model programs privately, without npm or cmd.exe shims."""
import base64
import hashlib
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
        with urllib.request.urlopen("https://registry.npmjs.org/" + url, timeout=120) as source, archive.open("wb") as output:
            shutil.copyfileobj(source, output)
        with archive.open("rb") as source:
            if hashlib.file_digest(source, "sha512").digest() != base64.b64decode(checksum):
                raise ValueError(f"Invalid download for {name}")
        with tarfile.open(archive) as package:
            package.extractall(temp, filter="data")
        (Path(temp) / folder).rename(target)


if __name__ == "__main__":
    install(sys.argv[1], Path(sys.argv[2]))
