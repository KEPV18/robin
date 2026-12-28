"""Offline Graph contract tests. Exercise MSAL's real token-cache format with a fake authority."""
from datetime import datetime, timezone
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from unittest.mock import patch

app=Path(os.getenv('ROBIN_TEST_APP',Path(__file__).resolve().parents[1]))
sys.path.insert(0,str(app/'desktop/electron'))
import msal
import microsoft as m


def rejected(fn):
    try:
        fn()
    except m.UserError:
        return
    raise AssertionError('Operation should have been denied')


class Transport:
    def __init__(self):
        self.calls=[]
        self.responses=[]
    def request(self,method,url,**options):
        self.calls.append((method,url,options))
        assert url.startswith(m.ROOT+'/')
        assert options['headers']['Authorization']=='Bearer dummy'
        assert options['allow_redirects'] is False
        status,body=self.responses.pop(0)
        class Reply:
            status_code=status
            def json(self):
                return body
        return Reply()


options=dict(mail=True,calendar=True,teams=True,drafts=True,brief=True)
transport=Transport()
graph=m.Graph('dummy',options,transport)
assert m.permissions({'drafts':True,'mail':True})==['Mail.ReadWrite']
assert m.permissions({'mail':True})==['Mail.ReadBasic']
rejected(lambda:m.permissions({}))
rejected(lambda:m.Graph('dummy',{'drafts':True},transport).mail())
rejected(lambda:m.Graph('dummy',{'mail':True},transport).draft('Title','Text'))
rejected(lambda:graph.draft(None,'Text'))
rejected(lambda:graph.messages('../../other'))
assert not transport.calls
transport.responses=[
 (200,{'value':[{'isRead':True},{'id':'1','subject':'Budget token=secret','receivedDateTime':'2026-01-02T05:03:00Z',
                   'importance':'high','from':{'emailAddress':{'name':'Alex'}}}]}),
 (200,{'value':[{'subject':'Call','start':{'dateTime':'2026-01-02T08:00:00'}},{'isCancelled':True}]}),
 (200,{'value':[{'id':'19:room@thread.v2','topic':'Project news'}]}),
 (200,{'value':[{'body':{'contentType':'html','content':'<p>Shipping &amp; <b>billing</b></p>'},'from':None}]}),
 (403,{}),(429,{}),(302,{})]
mail,=graph.mail()
assert mail['sender']=='Alex' and mail['important'] and 'secret' not in mail['title']
assert 'body' not in transport.calls[-1][2]['params']['$select']
event,=graph.calendar(datetime(2026,1,2,6,0,tzinfo=timezone.utc))
assert event['title']=='Call' and transport.calls[-1][2]['params']['endDateTime'].startswith('2026-01-03T00:00:00')
chat,=graph.chats()
item,=graph.messages(chat['id'])
assert item['text']=='Shipping & billing' and '%40' in transport.calls[-1][1]
for _ in range(3):
    rejected(graph.mail)
assert not transport.responses
transport.responses=[(503,{}),(200,{'value':[]})]
with patch.object(m.time,'sleep') as backoff:
    assert graph.mail()==[]
    backoff.assert_called_once()

created={'id':'one/two'}
checked={**created,'subject':'Plan','isDraft':True,'toRecipients':[],'ccRecipients':[],'bccRecipients':[]}
for check in (checked,{**checked,'isDraft':False},{**checked,'ccRecipients':[{}]},{**checked,'subject':'Other'}):
    transport.responses=[(201,created),(200,check)]
    if check is checked:
        assert graph.draft('Plan','Review this first')=={'verified':True,'draft':True,'sent':False}
    else:
        rejected(lambda:graph.draft('Plan','Review this first'))
    post,get=transport.calls[-2:]
    assert post[0]=='POST' and post[1].endswith('/messages') and set(post[2]['json'])=={'subject','body'}
    assert get[0]=='GET' and get[1].endswith('one%2Ftwo')
transport.responses=[(503,{})]
n=len(transport.calls)
rejected(lambda:graph.draft('Plan','Review this first'))
assert len(transport.calls)==n+1

class Identity:
    def __init__(self,client_id,token_cache,authority,**kwargs):
        self.cache=token_cache
        assert authority=='https://login.microsoftonline.com/common'
    def initiate_device_flow(self,scopes):
        assert sorted(scopes)==['Calendars.ReadBasic','Chat.Read','Mail.ReadWrite']
        return {'user_code':'ABCD','device_code':'dummy-device','expires_in':300}
    def acquire_token_by_device_flow(self,flow):
        assert flow['device_code']=='dummy-device'
        self.cache.deserialize('{"test":"dummy-refresh"}')
        return {'access_token':'dummy-access'}
    def get_accounts(self):
        return [{'name':'test'}]
    def acquire_token_silent(self,scopes,account):
        assert 'dummy-refresh' in self.cache.serialize()
        return {'access_token':'dummy-access'}

with TemporaryDirectory() as directory,patch.object(msal,'PublicClientApplication',Identity):
    root=Path(directory)
    def use(action,**kwargs):
        return m.handle(root,{'action':action,**kwargs})
    assert not use('status')['connected']
    rejected(lambda:use('begin',clientId='bad',options=options))
    client='11111111-2222-4333-8444-555555555555'
    result=use('begin',clientId=client,options=options)
    assert result['code']=='ABCD' and 'dummy-device' not in str(result)
    if sys.platform=='win32':
        assert 'dummy-device' not in (root/'graph-pending.json').read_text()
    use('cancel')
    rejected(lambda:use('complete'))
    use('begin',clientId=client,options=options)
    assert use('complete')['connected']
    assert 'dummy' not in str(use('status'))
    if sys.platform=='win32':
        assert 'dummy-refresh' not in (root/'graph-session.json').read_text()
    with patch.object(m.Graph,'mail',return_value=['header']),patch.object(m.Graph,'calendar',return_value=['meeting']):
        assert use('brief')==dict(connected=True,mail=['header'],events=['meeting'])
    use('disconnect')
    assert not any(root.iterdir())
print('Microsoft account, scopes, cancellation, calendar, Teams, draft verification and revocation passed.')
