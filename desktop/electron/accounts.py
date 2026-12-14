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


def grant(service):
    if service != 'gmail_alerts':
        for group in root.glob('group-*.json'):
            if service in group.stem[6:].split('+'):
                return group
    return root / (service+'.json')


previous_signin=Path.home()/'.hermes/google_token.json'
prefix='https://www.googleapis.com/auth/'


def prior_grant(config):
    try:
        old=json.loads(previous_signin.read_text())
        if (old.get('client_id')==config['client_id'] and old.get('client_secret')==config['client_secret']
                and old.get('token_uri')=='https://oauth2.googleapis.com/token' and old.get('refresh_token')):
            return old
    except (OSError, ValueError, KeyError):
        pass
    return {}


def options(client):
    if not client:
        return {'missing':True}
    config=json.loads(Path(client).read_text()).get('installed',{})
    fixed='http://localhost:1' in config.get('redirect_uris',[])
    if not fixed:
        return {'fixed':False}
    scopes=prior_grant(config).get('scopes',[])
    return {'fixed':True,'available':[s for s,(_,scope) in services.items() if prefix+scope in scopes]}


def reuse(config,scopes):
    from google.oauth2.credentials import Credentials
    from google.auth.transport.requests import Request
    from google.auth.exceptions import RefreshError
    old=prior_grant(config)
    if not set(scopes).issubset(old.get('scopes',[])):
        raise ValueError()
    creds=Credentials(None,refresh_token=old['refresh_token'],token_uri='https://oauth2.googleapis.com/token',
                      client_id=config['client_id'],client_secret=config['client_secret'],scopes=scopes)
    try:
        creds.refresh(Request())
    except RefreshError:
        return None
    return creds


def connect(client, selected, use_previous=False):
    from google_auth_oauthlib.flow import InstalledAppFlow
    if not selected or any(s not in services for s in selected) or len(set(selected))!=len(selected):
        raise ValueError()
    if 'gmail_alerts' in selected and len(selected)!=1:
        raise ValueError()
    if any(grant(s).exists() for s in selected):
        return {'error':'Already connected. Refresh Connections first.'}
    config=json.loads(Path(client).read_text()).get('installed',{})
    if (config.get('auth_uri')!='https://accounts.google.com/o/oauth2/auth'
            or config.get('token_uri')!='https://oauth2.googleapis.com/token'
            or not config.get('client_id') or not config.get('client_secret')):
        return {'error':'Choose a Google OAuth client JSON of type Desktop app.'}
    scopes=[prefix+services[s][1] for s in selected]
    if use_previous:
        creds=reuse(config,scopes)
        if not creds:
            return {'error':'The saved Google sign-in was rejected. Use Advanced setup with a new Desktop OAuth client.'}
    else:
        if 'http://localhost:1' in config.get('redirect_uris',[]):
            return {'error':'This client has a fixed redirect. Use the saved sign-in or choose a new Desktop OAuth client in Advanced setup.'}
        flow=InstalledAppFlow.from_client_config({'installed':config},scopes,autogenerate_code_verifier=True)
        creds=flow.run_local_server(host='127.0.0.1',port=0,timeout_seconds=120,
            authorization_prompt_message=None,prompt='consent select_account',
            success_message='Google sign-in received. Return to Robin to check the result.')
    granted=creds.granted_scopes if creds.granted_scopes is not None else creds.scopes
    if not creds.refresh_token or not set(scopes).issubset(granted or []):
        return {'error':'Missing permissions or offline access. Try fewer services and approve each selected permission.'}
    if 'gmail' in selected or 'gmail_alerts' in selected:
        from googleapiclient.discovery import build
        try:
            build('gmail','v1',credentials=creds,static_discovery=True).users().getProfile(
                userId='me',fields='historyId').execute()
        except Exception:
            return {'error':'Gmail verification failed. Check the network, Gmail API and account permissions. Nothing was connected.'}
    if any(grant(s).exists() for s in selected):
        return {'error':'Connections changed. Refresh and try again.'}
    target=grant(selected[0]) if len(selected)==1 else root/('group-'+'+'.join(sorted(selected))+'.json')
    if selected==['gmail_alerts']:
        (root/'inbox-since').write_text(str(int(time.time())))
    save(target,creds)
    return {'message':'Connected to '+', '.join(selected)}


def run(data):
    action = data["action"]
    service = data.get("target")
    github = root / "gh"
    if action=='options':
        return options(data.get('client'))
    if action == "status":
        return {s: grant(s).stem[6:] if grant(s).name.startswith('group-') else grant(s).exists() for s in services} | {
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
    if action=='connect':
        return connect(data['client'],service if isinstance(service,list) else [service],data.get('reuse') is True)
    version, scope = services[service]
    path = grant(service)
    cursor=root/'inbox-since'
    if action == "disconnect":
        if service=='gmail_alerts':
            cursor.unlink(missing_ok=True)
        path.unlink(missing_ok=True)
        return {"disconnected": True}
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
        return {"error": "Open the GOOGLE button in Robin and connect this service first."}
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
    if not path.exists():
        return {'error':'Service disconnected.'}
    save(path, creds)
    text = json.dumps(response, ensure_ascii=False)
    return {"result": text[:10000], "truncated": len(text) > 10000}


if __name__ == "__main__":
    try:
        print(json.dumps(run(json.load(sys.stdin))))
    except Exception as error:
        print(json.dumps({"error": f"Account operation failed ({type(error).__name__}). Check permissions and request details."}))
