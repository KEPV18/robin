"""Copy what Robin has learned to the owner's Google Drive, without any key or sign-in.

One zip a day goes into a Drive folder named "Robin Backup". Only the newest copies are kept.
Restoring is unzipping it back over ~/.local/share/robin (see docs/ARCHITECTURE.md).
"""
import io
import json
import time
import zipfile
from pathlib import Path

FOLDER = "Robin Backup"
KEEP = 10
MARK = {"robin": "backup"}
# Relative to Robin's data folder. Folders are copied whole, minus anything in NEVER.
DATA = ["memory.json", "dictionary.json", "voiceprint.json", "whatsapp-names.json", "voice-address.json",
        "skills", "learned.json"]
# Relative to the agent profile.
AGENT = ["SOUL.md", "config.yaml", "memories", "skills", "references", "cron/jobs.json",
         "desktop-permissions.json", "catalog.json"]
# Sign-ins, keys and pairing secrets never leave this computer, even to the owner's own Drive.
NEVER = {"auth.json", ".env", "providers.json", "gateway.key", "google_client_secret.json",
         "previous-google-client.json", "phone.json", "connections", "pairing", "gh"}
LIMIT = 50 * 1024 * 1024


def files(data, agent):
    for base, names, prefix in ((Path(data), DATA, "data"), (Path(agent), AGENT, "agent")):
        for name in names:
            path = base / name
            found = [path] if path.is_file() else sorted(p for p in path.rglob("*") if p.is_file()) if path.is_dir() else []
            for item in found:
                parts = item.relative_to(base).parts
                if NEVER & set(parts) or item.suffix in (".lock", ".tmp") or item.is_symlink():
                    continue
                yield item, prefix + "/" + "/".join(parts)


def build(data, agent):
    blob = io.BytesIO()
    count = 0
    with zipfile.ZipFile(blob, "w", zipfile.ZIP_DEFLATED) as archive:
        for path, name in files(data, agent):
            archive.write(path, name)
            count += 1
            if blob.tell() > LIMIT:
                raise ValueError("backup too large")
        archive.writestr("ROBIN-BACKUP.txt", "Unzip: data/* -> ~/.local/share/robin/, agent/* -> ~/.local/share/robin/agent/\n")
    return blob.getvalue(), count


def folder(drive):
    query = ("mimeType='application/vnd.google-apps.folder' and trashed=false and name='%s' "
             "and appProperties has { key='robin' and value='backup' }" % FOLDER)
    found = drive.list(q=query, fields="files(id)", spaces="drive").execute().get("files", [])
    if found:
        return found[0]["id"]
    return drive.create(body={"name": FOLDER, "mimeType": "application/vnd.google-apps.folder", "appProperties": MARK},
                        fields="id").execute()["id"]


def upload(drive, blob, name, keep=KEEP):
    """drive is a Drive v3 files() resource."""
    from googleapiclient.http import MediaIoBaseUpload
    parent = folder(drive)
    made = drive.create(body={"name": name, "parents": [parent], "appProperties": MARK},
                        media_body=MediaIoBaseUpload(io.BytesIO(blob), mimetype="application/zip", resumable=False),
                        fields="id").execute()
    query = "'%s' in parents and trashed=false and appProperties has { key='robin' and value='backup' }" % parent
    copies = drive.list(q=query, orderBy="createdTime desc", fields="files(id)", pageSize=100).execute().get("files", [])
    removed = 0
    for item in copies[keep:]:
        # Only copies Robin made itself, and never the one just written.
        if item["id"] != made["id"]:
            drive.delete(fileId=item["id"]).execute()
            removed += 1
    return {"id": made["id"], "kept": min(len(copies), keep), "removed": removed}


def run(drive, data, agent, now=None):
    now = now or time.time()
    blob, count = build(data, agent)
    name = time.strftime("robin-%Y-%m-%d-%H%M.zip", time.localtime(now))
    result = upload(drive, blob, name)
    state = Path(data) / "backup-state.json"
    state.write_text(json.dumps({"at": int(now), "name": name, "size": len(blob), "files": count}))
    return {"name": name, "size": len(blob), "files": count, "kept": result["kept"]}
