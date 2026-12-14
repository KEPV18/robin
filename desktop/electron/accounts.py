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


prefix='https://www.googleapis.com/auth/'


def desktop_config(client):
    if not client:
        return None
    try:
        config=json.loads(Path(client).read_text()).get('installed',{})
        if (config.get('auth_uri')=='https://accounts.google.com/o/oauth2/auth'
                and config.get('token_uri')=='https://oauth2.googleapis.com/token'
                and config.get('client_id') and config.get('client_secret')
                and any(url in ('http://localhost','http://localhost/','http://127.0.0.1','http://127.0.0.1/')
                        for url in config.get('redirect_uris',[]))):
            return {k:config[k] for k in ('auth_uri','token_uri','client_id','client_secret','redirect_uris')}
    except (ValueError, OSError, TypeError, AttributeError):
        pass
    return None


def log_stage(stage):
    # Only fixed stages and sanitized application outcomes belong in this file.
    try:
        with (root/'sign-in.log').open('a') as log:
            log.write(f'{time.strftime("%Y-%m-%d %H:%M:%S")} browser {stage}\n')
    except OSError:
        pass


class SignInBrowser:
    def open(self,url,**options):
        import webbrowser
        browser=webbrowser.get()
        if isinstance(browser,SignInBrowser) or not browser.open(url,**options):
            raise webbrowser.Error()
        log_stage('browser launch accepted, waiting for consent')
        return True


def connect(client, selected):
    from google_auth_oauthlib.flow import InstalledAppFlow
    if not selected or any(s not in services for s in selected) or len(set(selected))!=len(selected):
        raise ValueError()
    if 'gmail_alerts' in selected and len(selected)!=1:
        raise ValueError()
    if any(grant(s).exists() for s in selected):
        return {'error':'Already connected. Refresh Connections first.'}
    config=desktop_config(client)
    if not config:
        return {'error':'A compatible Google Desktop app client is required. Choose a Desktop OAuth JSON file and retry.'}
    scopes=[prefix+services[s][1] for s in selected]
    flow=InstalledAppFlow.from_client_config({'installed':config},scopes,autogenerate_code_verifier=True)
    import webbrowser
    from google_auth_oauthlib.flow import WSGITimeoutError
    webbrowser.register('robin-sign-in',None,SignInBrowser())
    log_stage('starting sign-in for '+str(len(selected))+' services')
    try:
        creds=flow.run_local_server(host='127.0.0.1',port=0,timeout_seconds=150,browser='robin-sign-in',
            authorization_prompt_message=None,prompt='consent select_account',
            success_message='Google sign-in received. Return to Robin to check the result.')
    except WSGITimeoutError:
        return {'error':'No response from Google. Check the browser for a sign-in error and retry.'}
    except webbrowser.Error:
        return {'error':'Could not open the default browser. Check your browser settings and retry.'}
    log_stage('consent returned, checking permissions')
    granted=creds.granted_scopes if creds.granted_scopes is not None else creds.scopes
    if not creds.refresh_token or not set(scopes).issubset(granted or []):
        return {'error':'Missing permissions or offline access. Try fewer services and approve each selected permission.'}
    if 'gmail' in selected or 'gmail_alerts' in selected:
        from googleapiclient.discovery import build
        try:
            build('gmail','v1',credentials=creds,static_discovery=True).users().getProfile(
                userId='me',fields='historyId').execute()
        except Exception as exc:
            code=getattr(getattr(exc,'resp',None),'status',None)
            reason={401:'Sign-in expired. Sign in again.',403:'Check the Gmail API and account permissions.',
                    429:'Too many requests. Wait and retry.'}.get(code,'Check the network and Gmail API.')
            return {'error':'Gmail verification failed. '+reason}
    if any(grant(s).exists() for s in selected):
        return {'error':'Connections changed. Refresh and try again.'}
    target=grant(selected[0]) if len(selected)==1 else root/('group-'+'+'.join(sorted(selected))+'.json')
    if selected==['gmail_alerts']:
        (root/'inbox-since').write_text(str(int(time.time())))
    if Path(client)!=root.parent/'google_client_secret.json':
        private=root.parent/'google_client_secret.json'
        temp=private.with_suffix('.tmp')
        temp.write_text(json.dumps({'installed':config}))
        temp.chmod(0o600)
        temp.replace(private)
    save(target,creds)
    return {'message':'Connected to '+', '.join(selected)}


def sheet_preview(data):
    from google.oauth2.credentials import Credentials
    from googleapiclient.discovery import build
    key=data.get('key','')
    gid=data.get('gid')
    page=data.get('page',0)
    if not re.fullmatch(r'[a-zA-Z0-9_-]{10,180}',key) or not isinstance(page,int) or not 0<=page<200000:
        return {'error':'Invalid Google Sheets link or page.'}
    path=grant('sheets')
    if not path.exists():
        return {'error':'Connect Google Sheets in Robin before opening this file.'}
    try:
        creds=Credentials.from_authorized_user_file(path)
        token=creds.token
        api=build('sheets','v4',credentials=creds,static_discovery=True).spreadsheets()
        book=api.get(spreadsheetId=key,fields='properties(title),sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)))').execute()
        sheets=[item['properties'] for item in book['sheets']]
        tab=next((s for s in sheets if gid is None or str(s['sheetId'])==str(gid)),None)
        if not tab:
            return {'error':'The linked worksheet was not found.'}
        grid=tab.get('gridProperties',{})
        start=page*50+1
        end=min(start+49,grid.get('rowCount',start+49))
        if start>end:
            return {'error':'No more rows on this worksheet.'}
        title=tab['title'].replace("'","''")
        area=f"'{title}'!A{start}:Z{end}"
        result=api.values().get(spreadsheetId=key,range=area,valueRenderOption='FORMATTED_VALUE').execute()
        if not path.exists():
            return {'error':'Sheets access was disconnected.'}
        if creds.token!=token:
            save(path,creds)
        values=result.get('values',[])
        return dict(title=book['properties']['title'],tabs=[dict(id=t['sheetId'],name=t['title']) for t in sheets],
                    gid=tab['sheetId'],area=area,page=page,more=end<grid.get('rowCount',end),
                    values=[[str(cell)[:300] for cell in row[:26]] for row in values[:50]])
    except Exception as exc:
        status=getattr(getattr(exc,'resp',None),'status',None)
        return {'error':{401:'Google sign-in expired. Reconnect Sheets.',
                         403:'Google refused access. Check file sharing and the Sheets API in Google Cloud.',
                         404:'Sheet not found or not shared with the connected Google account.',
                         429:'Google Sheets is busy. Retry shortly.'}.get(status,'Could not verify Google Sheets access. Check the connection and retry.')}


def run(data):
    if data['action']=='sheetPreview':
        return sheet_preview(data)
    action = data["action"]
    service = data.get("target")
    github = root / "gh"
    if action=='options':
        ready=bool(desktop_config(data.get('client')))
        log_stage('configuration ready' if ready else 'compatible configuration needed')
        return {'ready':ready}
    if action == "status":
        return {s: grant(s).stem[6:] if grant(s).name.startswith('group-') else grant(s).exists() for s in services} | {
            "github": (github / "hosts.yml").exists()}
    if service == "github" and action in ("connect", "disconnect"):
        if action == "disconnect":
            (github / "hosts.yml").unlink(missing_ok=True)
            return {"disconnected": True}
        return {'error':'Start GitHub sign-in from the Robin desktop account panel.'}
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
        return connect(data['client'],service if isinstance(service,list) else [service])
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
    request={}
    try:
        request=json.load(sys.stdin)
        result=run(request)
    except Exception as error:
        reason=type(error).__name__
        result={'error':f'Account operation failed ({reason}). Check permissions and request details.'}
    if request.get('action')=='connect':
        # Never record the callback, account, authorization URL or exception message.
        log_stage(result.get('error','connected'))
    print(json.dumps(result))
