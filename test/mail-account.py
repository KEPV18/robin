"""Gmail helper behind the mail panel, against a fake client."""
import base64, email, os, sys, tempfile
from pathlib import Path
home=tempfile.mkdtemp(); os.environ['ROBIN_AGENT_HOME']=home
sys.path.insert(0,str(Path(__file__).parent.parent/'desktop/electron'))
import accounts
accounts.grant('gmail').write_text('{}')
b=lambda t:base64.urlsafe_b64encode(t.encode()).decode().rstrip('=')
page='<style>x{}</style><p>عندنا وظيفة</p><a href="https://example.org/job?a=1">View <b>job</b></a><a href="javascript:alert(1)">bad</a><a href="https://example.org/p"><img></a>'
full={'id':'abcde12345','threadId':'t1','internalDate':'5','labelIds':['UNREAD'],'payload':{'mimeType':'multipart/mixed','headers':[
    {'name':'From','value':'Dana <dana@example.com>'},{'name':'Subject','value':'Job'},{'name':'Message-ID','value':'<m1@x>'}],
    'parts':[{'mimeType':'text/html','body':{'data':b(page)}},{'mimeType':'application/pdf','filename':'cv.pdf','body':{}}]}}
sent=[]
class Call:
    def __init__(self,v): self.v=v
    def execute(self): return self.v
class Fake:
    def users(self): return self
    def messages(self): return self
    def list(self,**k): return Call({'messages':[{'id':'abcde12345'}]})
    def get(self,**k): return Call(full)
    def send(self,**k): sent.append(k['body']); return Call({'id':'s'})
run=lambda **d: accounts.mail(d,Fake())
assert run(action='mailList')['items'][0]['unread']
asked=[]
_list=Fake.list
def counted(self,**k): asked.append(k['maxResults']); return _list(self,**k)
Fake.list=counted
assert run(action='mailList',count=50)['items'][0]['snippet']=='' and run(action='mailList',count='x') and asked==[20,8],asked
Fake.list=_list
m=run(action='mailOpen',target='abcde12345')
assert 'عندنا وظيفة' in m['text'] and 'x{}' not in m['text'] and m['attachments']==['cv.pdf'] and m['replyTo']=='dana@example.com'
assert m['links']==[{'n':1,'label':'View job','url':'https://example.org/job?a=1'}],m['links']
assert run(action='mailOpen',target='../x')['error']
assert run(action='mailSend',to=['dana@example.com'],subject='Re: Job\nBcc: evil@x.y',body='تمام',replyTo='abcde12345')['sent']
raw=email.message_from_bytes(base64.urlsafe_b64decode(sent[0]['raw']))
assert sent[0]['threadId']=='t1' and raw['In-Reply-To']=='<m1@x>' and raw['Bcc'] is None and raw.get_payload(decode=True).decode().strip()=='تمام'
plain=accounts.message_text({'mimeType':'text/plain','body':{'data':b('Apply (https://ct.example.org/?token='+'a'*60+') now')}})
assert plain[0]=='Apply (ct.example.org) now' and plain[2][0]['url'].endswith('a'*60),plain
print('mail account: ok')
