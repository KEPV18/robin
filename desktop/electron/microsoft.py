"""Delegated Microsoft Graph access. MSAL owns device sign-in, token refresh and expiry."""
from datetime import datetime, timezone, timedelta
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import re
import sys
import time
from urllib.parse import quote

sys.path.insert(0,str(Path(__file__).resolve().parent))
import private_store
ROOT = 'https://graph.microsoft.com/v1.0/me'
SCOPE = {'mail':'Mail.ReadBasic','calendar':'Calendars.ReadBasic','teams':'Chat.Read','drafts':'Mail.ReadWrite'}
APP_ID = re.compile(r'[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}')


class UserError(Exception):
    pass


def permissions(options):
    scopes = sorted({value for key, value in SCOPE.items() if options.get(key) is True})
    if 'Mail.ReadWrite' in scopes and 'Mail.ReadBasic' in scopes:
        scopes.remove('Mail.ReadBasic')
    if not scopes:
        raise UserError('Select a Microsoft service first.')
    return scopes


def summary(text, limit=300):
    s=' '.join(str(text or '').split())
    return re.sub(r'(?i)(?:bearer\s+|(?:api[_ -]?key|token|password)\s*[:=]\s*)\S+|(?:sk-|ghp_|github_pat_|AIza)[\w-]{15,}', '[redacted]',s)[:limit]


class Plain(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts=[]
    def handle_data(self,text):
        self.parts.append(text)


def utc(text):
    raw=text.replace('Z','+00:00')
    dt=datetime.fromisoformat(raw)
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


class Graph:
    def __init__(self, token, options, session=None):
        if session is None:
            import requests
            session=requests.Session()
        self.session=session
        self.token=token
        self.options=options

    def need(self, service):
        if self.options.get(service) is not True:
            raise UserError('Reconnect with the required permission first.')

    def request(self, path, params=None, body=None):
        # Only application-defined paths are passed here. Never follow links returned by a message.
        headers={'Authorization':'Bearer '+self.token, 'Accept':'application/json'}
        for attempt in range(2):
            result=self.session.request('POST' if body is not None else 'GET', ROOT+path,
                headers=headers,params=params,json=body,allow_redirects=False,timeout=(6,18))
            # A brief upstream outage permits one more read, never a second write.
            if body is not None or attempt or result.status_code not in (502,503,504):
                break
            time.sleep(0.3)
        if result.status_code in (401,403):
            raise UserError('Microsoft denied this operation. Check the signed-in account and permissions.')
        if result.status_code==429:
            raise UserError('Microsoft is limiting requests. Try again later.')
        if not 200<=result.status_code<300:
            raise UserError('Microsoft Graph did not complete this request.')
        return result.json()

    def mail(self):
        self.need('mail')
        response=self.request('/mailFolders/inbox/messages',{'$top':25,'$orderby':'receivedDateTime desc',
            '$select':'id,subject,from,receivedDateTime,isRead,importance'})
        return [dict(id='outlook/'+entry['id'],source='Outlook',title=summary(entry.get('subject')),
            sender=summary(((entry.get('from') or {}).get('emailAddress') or {}).get('name')),
            at=int(utc(entry['receivedDateTime']).timestamp()*1000),important=entry.get('importance')=='high')
            for entry in response.get('value',[]) if not entry.get('isRead')]

    def calendar(self, now=None):
        self.need('calendar')
        now=now or datetime.now().astimezone()
        end=(now+timedelta(days=1)).replace(hour=0,minute=0,second=0,microsecond=0)
        result=self.request('/calendarView',{'startDateTime':now.isoformat(),'endDateTime':end.isoformat(),
            '$top':50,'$orderby':'start/dateTime','$select':'subject,start,end,isAllDay,isCancelled'})
        return [dict(title=summary(e.get('subject')) or 'Meeting',source='Outlook',
            body='All day' if e.get('isAllDay') else utc(e['start']['dateTime']).astimezone().strftime('%H:%M'))
            for e in result.get('value',[]) if not e.get('isCancelled')]

    def chats(self):
        self.need('teams')
        result=self.request('/chats',{'$top':25})
        return [dict(id=entry['id'],title=summary(entry.get('topic') or entry.get('chatType') or 'Chat'),
                     updated=entry.get('lastUpdatedDateTime')) for entry in result.get('value',[])]

    def messages(self, chat):
        self.need('teams')
        if not re.fullmatch(r'[\w@.:-]{4,300}',chat) or chat in ('.','..'):
            raise UserError('Invalid Teams chat.')
        result=self.request('/chats/'+quote(chat,safe='')+'/messages',{'$top':12,'$orderby':'createdDateTime desc'})
        messages=[]
        for entry in result.get('value',[]):
            body=entry.get('body',{})
            text=body.get('content','')
            if body.get('contentType')=='html':
                reader=Plain()
                reader.feed(text)
                text=' '.join(reader.parts)
            sender=((entry.get('from') or {}).get('user') or {}).get('displayName')
            messages.append(dict(sender=summary(sender),text=summary(text,650),at=entry.get('createdDateTime')))
        return messages

    def draft(self, subject, text):
        self.need('drafts')
        subject=' '.join(subject.split()) if isinstance(subject, str) else ''
        if not 1<=len(subject)<=180 or not isinstance(text,str) or not 1<=len(text.strip())<=6000:
            raise UserError('Add a short subject and a message of up to 6,000 characters.')
        try:
            # Never attach recipients or call a send endpoint. A lost response is not a reason to POST again.
            created=self.request('/messages',body={'subject':subject,'body':{'contentType':'Text','content':text}})
            check=self.request('/messages/'+quote(created['id'],safe=''),
                {'$select':'id,isDraft,subject,toRecipients,ccRecipients,bccRecipients'})
            if check.get('isDraft') is not True or check.get('subject')!=subject or check.get('id')!=created['id'] or \
                    any(check.get(key)!=[] for key in ('toRecipients','ccRecipients','bccRecipients')):
                raise ValueError()
        except Exception as exc:
            raise UserError('Could not confirm the result. Check Outlook Drafts before trying again.') from exc
        return {'draft':True,'verified':True,'sent':False}


def save(file, data):
    private_store.write(file,json.dumps(data,separators=(',',':')))


def load(file):
    if not file.exists():
        return {}
    return json.loads(private_store.unpack(file.read_text(encoding='utf8'),file.name))


def handle(folder, req):
    import msal
    saved=folder/'graph-session.json'
    pending=folder/'graph-pending.json'
    action=req['action']
    if action in ('disconnect','cancel'):
        pending.unlink(missing_ok=True)
        if action=='disconnect':
            saved.unlink(missing_ok=True)
        return {'done':True}
    current=load(saved)
    if action=='status':
        return {'connected':bool(current),'options':current.get('options',{}),'clientId':current.get('id','')}
    cache=msal.SerializableTokenCache()
    if action=='begin':
        app_id=str(req.get('clientId','')).strip()
        if not APP_ID.fullmatch(app_id):
            raise UserError('Enter your registered Microsoft public client application ID.')
        options={key:req.get('options',{}).get(key) is True for key in SCOPE}
        options['brief']=req.get('options',{}).get('brief') is True and (options['calendar'] or options['mail'])
        session={'id':app_id,'options':options}
    elif action=='complete':
        session=load(pending)
        if not session or time.time()>=session['expires']:
            pending.unlink(missing_ok=True)
            raise UserError('Sign-in expired. Start again.')
    else:
        if not current:
            raise UserError('Connect Microsoft from Robin settings.')
        session=current
        cache.deserialize(current['cache'])
    scopes=permissions(session['options'])
    app=msal.PublicClientApplication(session['id'],authority='https://login.microsoftonline.com/common',
          token_cache=cache,enable_pii_log=False,timeout=20)
    if action=='begin':
        pending.unlink(missing_ok=True)
        flow=app.initiate_device_flow(scopes=scopes)
        if 'user_code' not in flow:
            raise UserError('Microsoft could not start sign-in. Check the public client registration.')
        expires=int(time.time())+min(900,int(flow.get('expires_in',900)))
        save(pending,{**session,'flow':flow,'expires':expires})
        return dict(code=flow['user_code'],expires=expires)
    if action=='complete':
        try:
            result=app.acquire_token_by_device_flow(session['flow'])
            if not result.get('access_token') or not pending.exists():
                raise UserError('Microsoft sign-in was not completed.')
            save(saved,dict(id=session['id'],options=session['options'],cache=cache.serialize()))
            return dict(connected=True,options=session['options'])
        finally:
            pending.unlink(missing_ok=True)
    accounts=app.get_accounts()
    result=app.acquire_token_silent(scopes,account=accounts[0]) if len(accounts)==1 else None
    if not result or 'access_token' not in result:
        raise UserError('Sign in again to renew Microsoft access.')
    if cache.has_state_changed and saved.exists():
        save(saved,{**session,'cache':cache.serialize()})
    graph=Graph(result['access_token'],session['options'])
    if action=='inbox':return dict(mail=graph.mail())
    if action=='calendar':return dict(events=graph.calendar())
    if action=='chats':return dict(chats=graph.chats())
    if action=='messages':return dict(messages=graph.messages(str(req.get('chat',''))))
    if action=='draft':return graph.draft(req.get('subject',''),req.get('text'))
    if action=='brief' and session['options'].get('brief'):
        return dict(connected=True,mail=graph.mail() if graph.options.get('mail') else [],
                    events=graph.calendar() if graph.options.get('calendar') else [])
    raise UserError('Microsoft operation unavailable.')


if __name__=='__main__':
    try:
        response=handle(Path(os.environ['ROBIN_DATA']),json.loads(sys.stdin.buffer.readline(100000)))
    except UserError as exc:
        response={'error':str(exc)}
    except Exception:
        response={'error':'Microsoft connection unavailable. Check your network or sign in again.'}
    print(json.dumps(response,ensure_ascii=True))
