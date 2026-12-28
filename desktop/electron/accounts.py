"""Desktop-only account operations. Each call is authorized by the native window."""
import json
import time
import html
import html.parser
import os
from pathlib import Path
import re
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import private_store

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
    private_store.write(path, creds.to_json())


def read_grant(path):
    from google.oauth2.credentials import Credentials
    path = Path(path)
    raw = path.read_text(encoding='utf8')
    info = json.loads(private_store.unpack(raw, path.name))
    credentials = Credentials.from_authorized_user_info(info)
    if sys.platform == 'win32' and not raw.startswith(private_store.MARKER):
        if path.is_file() and path.read_text(encoding='utf8') == raw:
            private_store.write(path, raw)
    return credentials


def request_body(description, params):
    """Put fields that belong in the request body there. Models often pass them beside it."""
    if 'request' not in description or 'body' in params:
        return params
    known = {name.replace('.', '_') for name in description.get('parameters', {})} | {'fields', 'alt', 'quotaUser', 'prettyPrint'}
    known |= set(description.get('parameters', {}))
    body = {name: value for name, value in params.items() if name not in known}
    return {**{name: value for name, value in params.items() if name in known}, 'body': body} if body else params


def poll_inbox(client,since):
    messages=client.users().messages()
    refs=[]
    token=None
    while True:
        args=dict(userId='me',labelIds=['INBOX'],q='after:'+str(since),maxResults=100)
        if token:args['pageToken']=token
        page=messages.list(**args).execute()
        refs.extend(page.get('messages',[]))
        token=page.get('nextPageToken')
        if not token:break
    updates=[]
    for ref in refs:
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
        source = Path(client)
        raw = source.read_text(encoding='utf8')
        owned = source == root.parent/'google_client_secret.json'
        config=json.loads(private_store.unpack(raw, source.name) if owned else raw).get('installed',{})
        if (config.get('auth_uri')=='https://accounts.google.com/o/oauth2/auth'
                and config.get('token_uri')=='https://oauth2.googleapis.com/token'
                and config.get('client_id') and config.get('client_secret')
                and any(url in ('http://localhost','http://localhost/','http://127.0.0.1','http://127.0.0.1/')
                        for url in config.get('redirect_uris',[]))):
            if owned and sys.platform == 'win32' and not raw.startswith(private_store.MARKER):
                private_store.write(source, raw)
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
        private_store.write(private, json.dumps({'installed':config}))
    save(target,creds)
    return {'message':'Connected to '+', '.join(selected)}


def excel_preview(key,gid,page):
    """An Excel file that was uploaded to Drive and is only displayed by Google Sheets."""
    from googleapiclient.discovery import build
    path=grant('drive')
    if not path.exists():
        return {'error':'This is an Excel file on Google Drive. Connect Google Drive in Robin to open it.'}
    sys.path.insert(0,str(Path(__file__).parent))
    import excel
    files=build('drive','v3',credentials=read_grant(path),static_discovery=True).files()
    info=files.get(fileId=key,fields='name,mimeType,size',supportsAllDrives=True).execute()
    if info.get('mimeType')!=excel.TYPE:
        return {'error':'Robin can preview Google Sheets and .xlsx files. This file is another type; open it in Brave.'}
    if int(info.get('size') or 0)>excel.LIMIT:
        return {'error':'This Excel file is too large to preview. Open it in Brave.'}
    try:
        tabs,tab,start,values,more=excel.preview(files.get_media(fileId=key,supportsAllDrives=True).execute(),gid,page)
    except Exception:
        return {'error':'This Excel file could not be read. Open it in Brave.'}
    if not values and page:
        return {'error':'No more rows on this worksheet.'}
    name=tab[1].replace("'","''")
    return dict(title=info['name'],tabs=[dict(id=i,name=n) for i,n in tabs],gid=tab[0],page=page,more=more,
                area=f"'{name}'!A{start}:Z{start+max(len(values),1)-1}",values=values)


def sheet_preview(data):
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
        creds=read_grant(path)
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
        beyond=[]
        if grid.get('columnCount',26)>26:
            beyond=(api.values().get(spreadsheetId=key,range=f"'{title}'!AA1:AZ1").execute().get('values') or [[]])[0]
        result=api.values().get(spreadsheetId=key,range=area,valueRenderOption='FORMATTED_VALUE').execute()
        if not path.exists():
            return {'error':'Sheets access was disconnected.'}
        if creds.token!=token:
            save(path,creds)
        values=result.get('values',[])
        return dict(title=book['properties']['title'],tabs=[dict(id=t['sheetId'],name=t['title']) for t in sheets],
                    gid=tab['sheetId'],area=area,beyond=[str(c)[:80] for c in beyond if c],page=page,more=end<grid.get('rowCount',end),
                    values=[[str(cell)[:300] for cell in row[:26]] for row in values[:50]])
    except Exception as exc:
        status=getattr(getattr(exc,'resp',None),'status',None)
        if status==400:
            try:
                return excel_preview(key,gid,page)
            except Exception as failure:
                status=getattr(getattr(failure,'resp',None),'status',None)
        return {'error':{401:'Google sign-in expired. Reconnect Sheets.',
                         403:'Google refused access. Check file sharing and the Sheets API in Google Cloud.',
                         404:'Sheet not found or not shared with the connected Google account.',
                         429:'Google Sheets is busy. Retry shortly.'}.get(status,'Could not verify Google Sheets access. Check the connection and retry.')}


def notification_feed(service, since=0, now=None, today=False):
    from datetime import datetime, timedelta, timezone
    from googleapiclient.discovery import build
    dedicated = service == 'gmail' and grant('gmail_alerts').exists()
    path = grant('gmail_alerts' if dedicated else service)
    if not path.exists():
        return {'disconnected':True}
    creds = read_grant(path)
    client = build(service, services[service][0], credentials=creds, static_discovery=True)
    now = now or datetime.now().astimezone()
    def pages(method, **args):
        while True:
            page = method(**args).execute()
            yield from page.get('items', [])
            if not page.get('nextPageToken'):
                break
            args['pageToken'] = page['nextPageToken']
    if service == 'gmail':
        since = max(0,int(since))
        messages = poll_inbox(client,since)
        return {'items':messages} if path.exists() else {'disconnected':True}
    items=[]
    def add(key,title,body):
        items.append(dict(id=service+'/'+key,at=int(now.timestamp()*1000),title=title,body=body))
    if service=='calendar':
        end=(now+timedelta(days=1)).replace(hour=0,minute=0,second=0,microsecond=0) if today else now+timedelta(minutes=30)
        for e in pages(client.events().list, calendarId='primary',timeMin=now.isoformat(),
                       timeMax=end.isoformat(),singleEvents=True,orderBy='startTime',
                       fields='nextPageToken,items(id,status,summary,start,attendees(self,responseStatus))'):
            if e.get('status')=='cancelled' or any(a.get('self') and a.get('responseStatus')=='declined' for a in e.get('attendees',[])):
                continue
            start=e.get('start',{})
            stamp=start.get('dateTime')
            if stamp:
                local=datetime.fromisoformat(stamp.replace('Z','+00:00')).astimezone()
                if not now <= local <= end:continue
                body='Starts at '+local.strftime('%I:%M %p')
            elif start.get('date')==now.date().isoformat():
                stamp=start['date']
                body='All day today'
            else:continue
            add(e['id']+'/'+stamp,e.get('summary') or 'Calendar event',body)
    elif service=='tasks':
        for lst in pages(client.tasklists().list,maxResults=100,fields='items(id),nextPageToken'):
            for task in pages(client.tasks().list,tasklist=lst['id'],showCompleted=False,showDeleted=False,
                              dueMax=(now+timedelta(days=1)).astimezone(timezone.utc).isoformat(),
                              maxResults=100,fields='items(id,title,due,status),nextPageToken'):
                due=task.get('due','')[:10]
                if due and due<=now.date().isoformat() and task.get('status')!='completed':
                    add(lst['id']+'/'+task['id']+'/'+due,task.get('title') or 'Google task','Due '+due)
    return {'items':items} if path.exists() else {'disconnected':True}


class Plain(html.parser.HTMLParser):
    """Readable text and links from an HTML message."""
    anchor=False

    def __init__(self):
        super().__init__()
        self.out,self.hidden,self.links=[],0,[]

    def handle_starttag(self,tag,attrs):
        if tag=='a':
            self.links.append([dict(attrs).get('href') or '',''])
            self.anchor=True
        if tag in ('script','style','head','title'):self.hidden+=1
        elif tag in ('br','p','div','tr','li','h1','h2','h3','table'):self.out.append('\n')

    def handle_endtag(self,tag):
        if tag=='a':self.anchor=False
        if tag in ('script','style','head','title'):self.hidden=max(0,self.hidden-1)
        elif tag in ('p','div','tr','h1','h2','h3'):self.out.append('\n')

    def handle_data(self,text):
        if self.hidden:return
        self.out.append(re.sub(r'\s+',' ',text))
        if self.anchor:self.links[-1][1]+=text


def message_text(payload):
    """Return (text, attachment names, links), preferring the plain part for the text."""
    import base64
    plain,rich,files=[],[],[]
    def walk(part):
        if part.get('filename'):
            files.append(part['filename'][:120])
            return
        data=part.get('body',{}).get('data')
        kind=part.get('mimeType','')
        if data and kind in ('text/plain','text/html'):
            text=base64.urlsafe_b64decode(data+'=='[:-len(data)%4]).decode('utf-8','replace')
            (plain if kind=='text/plain' else rich).append(text)
        for child in part.get('parts',[]):walk(child)
    walk(payload)
    text='\n'.join(plain)
    parser=Plain()
    parser.feed('\n'.join(rich))
    if not text.strip():
        text=''.join(parser.out)
    found=[(url,' '.join(label.split())) for url,label in parser.links] or [(url,'') for url in re.findall(r'https?://[^\s<>"\')\]]+',text)]
    links,known=[],set()
    for url,label in found:
        if re.match(r'https?://',url) and url not in known and (label or not rich):
            known.add(url)
            links.append(dict(n=len(links)+1,label=label[:120] or url[:120],url=url[:4000]))
    text=re.sub('[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\u034f\u00ad]','',text.replace('\r\n','\n'))
    # Long tracking addresses can carry sign-in tokens. The numbered links keep the real address.
    text=re.sub(r'\(?https?://([^\s/?#)]+)[^\s)]{30,}\)?',r'(\1)',text)
    text=re.sub(r'[ \t\xa0]+\n','\n',text)
    return re.sub(r'\n{3,}','\n\n',text).strip(),files,links[:25]


def mail(data, client=None):
    from email.utils import parseaddr
    path=grant('gmail')
    if not path.exists():
        return {'error':'Connect Gmail in Robin first.'}
    if client is None:
        from googleapiclient.discovery import build
        client=build('gmail','v1',credentials=read_grant(path),static_discovery=True)
    messages=client.users().messages()
    action=data['action']
    def headers(item):
        return {h['name'].lower():h['value'] for h in item.get('payload',{}).get('headers',[])}
    def summary(item):
        h=headers(item)
        return dict(id=item['id'],**{'from':h.get('from','')[:200]},subject=h.get('subject','')[:300] or 'No subject',
                    date=int(item.get('internalDate',0)),unread='UNREAD' in item.get('labelIds',[]),
                    snippet=html.unescape(item.get('snippet',''))[:240])
    if action=='mailAddress':
        return {'address':client.users().getProfile(userId='me',fields='emailAddress').execute()['emailAddress']}
    if action=='mailList':
        query=str(data.get('target') or '')[:200] or 'in:inbox -category:promotions -category:social'
        try: count=min(20,max(1,int(data.get('count') or 8)))
        except (TypeError,ValueError): count=8
        page=messages.list(userId='me',q=query,maxResults=count).execute()
        return {'items':[summary(messages.get(userId='me',id=ref['id'],format='metadata',
                metadataHeaders=['From','Subject']).execute()) for ref in page.get('messages',[])]}
    if action=='mailOpen':
        if not re.fullmatch(r'[a-zA-Z0-9]{5,40}',str(data.get('target'))):
            return {'error':'Unknown message.'}
        item=messages.get(userId='me',id=data['target'],format='full').execute()
        text,files,links=message_text(item.get('payload',{}))
        h=headers(item)
        return summary(item)|dict(to=h.get('to','')[:300],replyTo=parseaddr(h.get('reply-to') or h.get('from',''))[1],
                                  text=text[:20000] or html.unescape(item.get('snippet','')),truncated=len(text)>20000,attachments=files[:12],links=links)
    if action!='mailSend':
        return {'error':'Unknown mail action.'}
    recipients=data.get('to')
    if not isinstance(recipients,list) or not recipients or len(recipients)>50 or any(
            not isinstance(addr,str) or not re.fullmatch(r'[^@\s]+@[^@\s]+\.[^@\s]+',addr.strip()) for addr in recipients):
        return {'error':'Add at least one valid recipient address.'}
    text=data.get('body')
    if not isinstance(text,str) or not text.strip() or len(text)>100000:
        return {'error':'Write a message body before sending.'}
    if data.get('replyTo') and not re.fullmatch(r'[a-zA-Z0-9]{5,40}',str(data.get('replyTo'))):
        return {'error':'Unknown message to reply to.'}
    from email.message import EmailMessage
    import base64
    note=EmailMessage()
    note['To']=', '.join(addr.strip() for addr in recipients)
    note['Subject']=' '.join(str(data.get('subject') or '').split())[:900]
    body={}
    if data.get('replyTo'):
        item=messages.get(userId='me',id=data['replyTo'],format='metadata',metadataHeaders=['Message-ID','References']).execute()
        h=headers(item)
        if h.get('message-id'):
            note['In-Reply-To']=h['message-id']
            note['References']=' '.join((h.get('references','')+' '+h['message-id']).split())
        body['threadId']=item['threadId']
    note.set_content(text)
    body['raw']=base64.urlsafe_b64encode(note.as_bytes()).decode()
    return {'sent':bool(messages.send(userId='me',body=body).execute().get('id'))}


def unknown_method(service, method, resource, easy):
    """Say what exists, so the next call is right."""
    names = [*easy.COMMANDS.get(service, ()), *resource._resourceDesc.get("resources", {}), *resource._resourceDesc.get("methods", {})]
    return {"error": f"Nothing was sent. {service} has no method {str(method)[:60]}. Available here: {', '.join(names)[:400]}."}


def run(data):
    if data['action'] in ('mailAddress','mailList','mailOpen','mailSend'):
        return mail(data)
    if data['action']=='sheetPreview':
        return sheet_preview(data)
    action = data["action"]
    service = data.get("target")
    github = root / "gh"
    if action=='notificationFeed' and service in ('gmail','calendar','tasks'):
        return notification_feed(service,data.get('since',0),today=data.get('today') is True)
    if action=='backup':
        path=grant('drive')
        if not path.exists():
            return {'error':'Connect Google Drive in Robin first.'}
        from googleapiclient.discovery import build
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        import backup
        creds=read_grant(path)
        result=backup.run(build('drive','v3',credentials=creds,static_discovery=True).files(),
                          data['data'],os.environ['ROBIN_AGENT_HOME'])
        save(path,creds)
        return result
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
    params = data.get("params") or {}
    if isinstance(params,str):
        try:
            params = json.loads(params)
        except ValueError:
            return {"error": "Invalid request parameters. Pass a JSON object."}
    if not isinstance(params, dict):
        return {"error": "Invalid request parameters. Pass a JSON object."}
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
            # "Which repo was pushed last" is the usual question; GitHub's default order is by name.
            if re.fullmatch(r"/(?:user|users/[\w.-]+|orgs/[\w.-]+)/repos", service) and "sort" not in params:
                params = {**params, "sort": "pushed"}
            if params:
                args[-1] += "?" + urlencode(params, doseq=True)
        elif params:
            args.extend(["--input", "-"])
        result = subprocess.run(args, input=json.dumps(params), text=True, capture_output=True,
                                timeout=45, env={**os.environ, "GH_CONFIG_DIR": str(github)})
        if result.returncode:
            return {"error": "GitHub request failed. Check permissions, path and sign-in."}
        text = slim_github(result.stdout)
        return {"result": text[:10000], "truncated": len(text) > 10000}
    if action=='connect':
        return connect(data['client'],service if isinstance(service,list) else [service])
    if not isinstance(service,str) or service not in services:
        return {"error":"Unknown Google service. Choose one of: "+", ".join(sorted(services))}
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
        from googleapiclient.discovery import build
        creds=read_grant(path)
        started=int(time.time())
        marker=cursor.read_text()
        messages=poll_inbox(build('gmail','v1',credentials=creds,static_discovery=True),int(marker))
        if not path.exists() or not cursor.exists() or cursor.read_text()!=marker:
            return {'messages':[]}
        cursor.write_text(str(max(int(marker),started-60)))
        return {'messages':messages}
    if action != "google" or not path.exists():
        return {"error": "Open the GOOGLE button in Robin and connect this service first."}
    from googleapiclient.discovery import build
    creds = read_grant(path)
    resource = build(service, version, credentials=creds, static_discovery=True)
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import google_easy
    # “sheets.read” means read.
    method = method.removeprefix(service + ".") if method.removeprefix(service + ".") in google_easy.COMMANDS.get(service, ()) else method
    if method in google_easy.COMMANDS.get(service, ()):
        result = google_easy.run(service, method, params, resource, lambda: build(
            'sheets', 'v4', credentials=read_grant(grant('sheets')), static_discovery=True))
        save(path, creds)
        text = json.dumps(result, ensure_ascii=False)
        return result if len(text) <= 10000 or method in ('fromSheet', 'likedMusic') else {'result': text[:10000], 'truncated': True}
    parts = method.split(".")
    for part in parts[:-1]:
        if part not in resource._resourceDesc.get("resources", {}):
            return unknown_method(service, method, resource, google_easy)
        resource = getattr(resource, part)()
    if parts[-1] not in resource._resourceDesc.get("methods", {}):
        return unknown_method(service, method, resource, google_easy)
    if any(k in params for k in ("media_body", "media_mime_type", "access_token", "oauth_token", "key")):
        raise ValueError()
    params = request_body(resource._resourceDesc['methods'][parts[-1]], params)
    response = getattr(resource, parts[-1])(**params).execute()
    if not path.exists():
        return {'error':'Service disconnected.'}
    save(path, creds)
    text = json.dumps(slim_google(service, method, params, response), ensure_ascii=False)
    return {"result": text[:10000], "truncated": len(text) > 10000}


KEEP_HEADERS = ("from", "to", "cc", "reply-to", "subject", "date", "message-id", "in-reply-to", "references")


def slim_message(item):
    """A Gmail message as a person reads it: who, what, when, the text and the attachment names.
    Routing and signature headers (Received, DKIM, ARC...) are most of a raw message and say nothing."""
    import datetime
    payload = item.get("payload") or {}
    out = {k: item[k] for k in ("id", "threadId", "labelIds", "snippet") if item.get(k)}
    if item.get("internalDate"):
        out["received"] = datetime.datetime.fromtimestamp(int(item["internalDate"]) / 1000).strftime("%Y-%m-%d %H:%M local time")
    headers = {h.get("name", "").lower(): h.get("value", "") for h in payload.get("headers") or []}
    out["headers"] = {k: headers[k][:500] for k in KEEP_HEADERS if headers.get(k)}
    if payload.get("parts") or (payload.get("body") or {}).get("data"):
        text, files, links = message_text(payload)
        out["text"] = text[:6000]
        if len(text) > 6000:
            out["text_cut"] = True
        if files:
            out["attachments"] = files
        if links:
            out["links"] = links[:15]
    return out


def doc_text(doc):
    """A Google Doc's words in reading order, with its title and end index (for edits)."""
    lines = []
    def walk(content):
        for block in content or []:
            if "paragraph" in block:
                lines.append("".join(e.get("textRun", {}).get("content", "") for e in block["paragraph"].get("elements", [])))
            elif "table" in block:
                for row in block["table"].get("tableRows", []):
                    cells = []
                    for cell in row.get("tableCells", []):
                        before = len(lines); walk(cell.get("content")); cells.append(" ".join(l.strip() for l in lines[before:])); del lines[before:]
                    lines.append(" | ".join(cells) + "\n")
            elif "tableOfContents" in block:
                walk(block["tableOfContents"].get("content"))
    body = (doc.get("body") or {}).get("content") or []
    walk(body)
    return {"documentId": doc.get("documentId"), "title": doc.get("title"), "endIndex": body[-1].get("endIndex") if body else None,
            "text": "".join(lines)}


def slim_google(service, method, params, response):
    """Readable answers for the verbose reads; anything asked with explicit fields or formats is left as it is."""
    if not isinstance(response, dict) or params.get("fields"):
        return response
    try:
        if service == "gmail" and method == "users.messages.get" and params.get("format", "full") == "full":
            return slim_message(response)
        if service == "gmail" and method == "users.threads.get" and params.get("format", "full") == "full":
            return {"id": response.get("id"), "messages": [slim_message(m) for m in response.get("messages") or []]}
        if service == "docs" and method == "documents.get" and not params.get("includeTabsContent"):
            return doc_text(response)
    except Exception:
        return response
    return response


GITHUB_TIME = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ")


def slim_github(raw):
    """GitHub's answers are mostly API links: keep the facts, and give times in local time.
    A repository list drops from ~6 KB to ~0.5 KB per repository, so a whole page fits."""
    import datetime
    try:
        data = json.loads(raw)
    except ValueError:
        return raw

    def local(value):
        at = datetime.datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=datetime.timezone.utc).astimezone()
        return at.strftime("%Y-%m-%d %H:%M local time")

    def walk(value):
        if isinstance(value, dict):
            out = {}
            for key, item in value.items():
                if key in ("node_id", "gravatar_id", "permissions", "topics") or (key.endswith("_url") and key != "html_url") or key == "url":
                    continue
                if key in ("owner", "user", "author", "committer", "actor", "assignee") and isinstance(item, dict) and "login" in item:
                    out[key] = item["login"]
                    continue
                if key == "license" and isinstance(item, dict):
                    out[key] = item.get("spdx_id")
                    continue
                if item in (None, "", [], {}) or item is False or key.startswith(("has_", "allow_")):
                    continue
                out[key] = walk(item)
            return out
        if isinstance(value, list):
            return [walk(item) for item in value]
        if isinstance(value, str) and GITHUB_TIME.fullmatch(value):
            return local(value)
        return value

    return json.dumps(walk(data), ensure_ascii=False, separators=(",", ":"))


if __name__ == "__main__":
    request={}
    try:
        request=json.load(sys.stdin)
        result=run(request)
    except Exception as error:
        reason=type(error).__name__
        result={'error':f'Account operation failed ({reason}). Check permissions and request details.'}
        if reason=='RefreshError' and 'invalid_grant' in str(error):
            # Google no longer accepts the saved sign-in; retrying or other tools cannot fix it.
            result={'error':'Google sign-in has expired or was revoked. Nothing was read or sent. The owner must reconnect: '
                    'Robin menu, Google · GitHub, Connect Google. Do not retry in this turn and do not try another way. '
                    'When the owner asks again later, call it again: it may be connected by then.','reconnect':'google'}
        if isinstance(error,TypeError) and re.match(r'(?:Got an unexpected keyword argument|Missing required parameter|Parameter) ',str(error)):
            # The request was malformed and never left this computer.
            result={'error':'Nothing was sent. '+str(error)[:200]+'. Writes need every path and query parameter plus body.'}
        if request.get('target')=='sheets' and getattr(getattr(error,'resp',None),'status',None)==400:
            result={'error':'The Sheets API refused this. If it is an Excel file on Drive, call action open with its docs.google.com link, then action read on that tab.'}
    if request.get('action')=='connect':
        # Never record the callback, account, authorization URL or exception message.
        log_stage(result.get('error','connected'))
    print(json.dumps(result))
