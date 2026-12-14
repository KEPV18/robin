"""Desktop-only account operations. Each call is authorized by the native window."""
import json
import time
import html
import os
from pathlib import Path
import re
import subprocess
import sys

os.umask(0o077)
for key in ("GH_TOKEN", "GITHUB_TOKEN", "GH_HOST", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"):
    os.environ.pop(key, None)
root = Path(os.environ["ROBIN_AGENT_HOME"]) / "connections"
root.mkdir(exist_ok=True, mode=0o700)
services = {
    "gmail_alerts": ("v1", "gmail.readonly"),
    "gmail": ("v1", "gmail.modify"),
    "calendar": ("v3", "calendar"),
    "drive": ("v3", "drive"),
    "docs": ("v1", "documents"),
    "sheets": ("v4", "spreadsheets"),
    "slides": ("v1", "presentations"),
    "people": ("v1", "contacts"),
    "tasks": ("v1", "tasks"),
    "forms": ("v1", "forms.body"),
    "youtube": ("v3", "youtube.force-ssl"),
    "meet": ("v2", "meetings.space.created"),
    "chat": ("v1", "chat.messages"),
    "classroom": ("v1", "classroom.courses"),
    "keep": ("v1", "keep"),
}


def save(path, creds):
    temp = path.with_suffix(".tmp")
    temp.write_text(creds.to_json())
    temp.replace(path)


def poll_inbox(client,since):
    messages=client.users().messages()
    results=messages.list(userId='me',labelIds=['INBOX'],q='after:'+str(since),maxResults=25).execute()
    updates=[]
    for ref in results.get('messages',[]):
        item=messages.get(userId='me',id=ref['id'],format='metadata',
            metadataHeaders=['Subject','From'],fields='id,internalDate,snippet,payload/headers').execute()
        headers={h['name'].lower():h['value'] for h in item.get('payload',{}).get('headers',[])}
        def safe(value):
            text=html.unescape(value).replace('\n',' ')
            return re.sub(r'(?i)(?:bearer\s+|(?:api[_ -]?key|token|password)\s*[:=]\s*)\S+|(?:sk-|ghp_|github_pat_|AIza)[\w-]{15,}|\b\d{4,8}\b', '[redacted]', text)[:220]
        updates.append(dict(id=item['id'],at=int(item['internalDate']),sender=safe(headers.get('from','')),
                            title=safe(headers.get('subject','No subject')),body=safe(item.get('snippet',''))))
    return updates


def run(data):
    action = data["action"]
    service = data.get("target")
    github = root / "gh"
    if action == "status":
        return {s: (root / (s + ".json")).exists() for s in services} | {
            "github": (github / "hosts.yml").exists()}
    if service == "github" and action in ("connect", "disconnect"):
        if action == "disconnect":
            (github / "hosts.yml").unlink(missing_ok=True)
            return {"disconnected": True}
        subprocess.Popen(["konsole", "-e", "gh", "auth", "login", "--hostname", "github.com",
                          "--web", "--git-protocol", "https", "--skip-ssh-key"],
                         env={**os.environ, "GH_CONFIG_DIR": str(github)}, start_new_session=True,
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return {"message": "Complete GitHub sign-in in the terminal, then reopen Connections."}
    params = json.loads(data.get("params") or "{}")
    if not isinstance(params, dict):
        raise ValueError()
    method = data.get("method", "")
    if action == "github":
        if not (github / "hosts.yml").exists():
            return {"error": "Connect GitHub in Privacy & permissions first."}
        if method not in ("GET", "POST", "PATCH", "PUT", "DELETE") or not re.fullmatch(r"/[a-zA-Z0-9_./-]+", service):
            raise ValueError()
        if ".." in service or "//" in service:
            raise ValueError()
        args = ["gh", "api", "--hostname", "github.com", "--method", method, service]
        if method == "GET":
            from urllib.parse import urlencode
            if params:
                args[-1] += "?" + urlencode(params, doseq=True)
        elif params:
            args.extend(["--input", "-"])
        result = subprocess.run(args, input=json.dumps(params), text=True, capture_output=True,
                                timeout=45, env={**os.environ, "GH_CONFIG_DIR": str(github)})
        if result.returncode:
            return {"error": "GitHub request failed. Check permissions, path and sign-in."}
        return {"result": result.stdout[:10000], "truncated": len(result.stdout) > 10000}
    version, scope = services[service]
    path = root / (service + ".json")
    cursor=root/'inbox-since'
    if action == "disconnect":
        if service=='gmail_alerts':
            cursor.unlink(missing_ok=True)
        path.unlink(missing_ok=True)
        return {"disconnected": True}
    if action == "connect":
        from google_auth_oauthlib.flow import InstalledAppFlow
        flow = InstalledAppFlow.from_client_secrets_file(data["client"], ["https://www.googleapis.com/auth/" + scope])
        creds = flow.run_local_server(host="127.0.0.1", port=0, timeout_seconds=120,
                                      authorization_prompt_message=None, prompt="consent",
                                      success_message="Robin Agent connected. You can close this tab.")
        if service=='gmail_alerts':
            cursor.write_text(str(int(time.time())))
        save(path, creds)
        return {"message": "Connected to " + service}
    if service=='gmail_alerts':
        if action!='poll' or not path.exists():
            raise ValueError()
        from google.oauth2.credentials import Credentials
        from googleapiclient.discovery import build
        creds=Credentials.from_authorized_user_file(path)
        started=int(time.time())
        marker=cursor.read_text()
        messages=poll_inbox(build('gmail','v1',credentials=creds,static_discovery=True),int(marker))
        if not path.exists() or not cursor.exists() or cursor.read_text()!=marker:
            return {'messages':[]}
        cursor.write_text(str(max(int(marker),started-60)))
        return {'messages':messages}
    if action != "google" or not path.exists():
        return {"error": "Connect this service in Privacy & permissions first."}
    from google.oauth2.credentials import Credentials
    from googleapiclient.discovery import build
    creds = Credentials.from_authorized_user_file(path)
    resource = build(service, version, credentials=creds, static_discovery=True)
    parts = method.split(".")
    for part in parts[:-1]:
        if part not in resource._resourceDesc.get("resources", {}):
            raise ValueError()
        resource = getattr(resource, part)()
    if parts[-1] not in resource._resourceDesc.get("methods", {}):
        raise ValueError()
    if any(k in params for k in ("media_body", "media_mime_type", "access_token", "oauth_token", "key")):
        raise ValueError()
    response = getattr(resource, parts[-1])(**params).execute()
    save(path, creds)
    text = json.dumps(response, ensure_ascii=False)
    return {"result": text[:10000], "truncated": len(text) > 10000}


if __name__ == "__main__":
    try:
        print(json.dumps(run(json.load(sys.stdin))))
    except Exception as error:
        print(json.dumps({"error": f"Account operation failed ({type(error).__name__}). Check permissions and request details."}))
