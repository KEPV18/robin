"""No live accounts, network, or scheduled work in the user profile."""
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from unittest.mock import MagicMock

with TemporaryDirectory() as home:
    os.environ.update(HERMES_HOME=home, ROBIN_AGENT_HOME=home, HERMES_EXEC_ASK='1')
    sys.path.insert(0, str(Path(sys.argv[1]) / 'engine'))
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop/electron'))
    import hermes_bootstrap
    from tools.cronjob_tools import cronjob
    from cron.jobs import list_jobs
    from accounts import poll_inbox
    result=json.loads(cronjob(action='create',schedule='30m',prompt='Summarize the test fixture',deliver='local'))
    assert (Path(home)/'cron/jobs.json').exists(),result
    job,=list_jobs()
    assert job['deliver']=='local'
    for action in ('pause','resume','remove'):
        result=json.loads(cronjob(action=action,job_id=job['id']))
        assert 'error' not in result,result
        assert bool(list_jobs())==(action=='resume')
    assert not list_jobs(include_disabled=True)
    client=MagicMock()
    messages=client.users().messages()
    messages.list.return_value.execute.return_value={'messages':[{'id':'one'}]}
    messages.get.return_value.execute.return_value={'id':'one','internalDate':'12000','snippet':'code 123456',
        'payload':{'headers':[{'name':'Subject','value':'Sample &amp; test'}]}}
    item,=poll_inbox(client,10)
    assert item['title']=='Sample & test' and item['body']=='code [redacted]'
    assert not messages.modify.called
    print('Isolated schedule lifecycle and simulated inbox passed.')

    from accounts import run,grant
    from unittest.mock import patch
    from google.oauth2.credentials import Credentials
    fixture=Path(home)/'desktop.json'
    fixture.write_text(json.dumps({'installed':{
        'auth_uri':'https://accounts.google.com/o/oauth2/auth',
        'token_uri':'https://oauth2.googleapis.com/token',
        'client_id':'example.invalid','client_secret':'fixture'}}))
    selected=['drive','calendar']
    request=dict(action='connect',target=selected,client=str(fixture))
    scopes=['https://www.googleapis.com/auth/'+s for s in selected]
    with patch('google_auth_oauthlib.flow.InstalledAppFlow.run_local_server') as oauth:
        oauth.return_value=Credentials('fixture',refresh_token='example',scopes=scopes,granted_scopes=scopes[:1])
        assert 'error' in run(request)
        assert not grant('drive').exists()
        oauth.return_value=Credentials('fixture',refresh_token='example',scopes=scopes,granted_scopes=scopes)
        assert 'message' in run(request)
        status=run({'action':'status'})
        assert status['calendar']==status['drive']=='calendar+drive' and not status['gmail_alerts']
        assert 'fixture' not in json.dumps(status)
        assert grant('drive').stat().st_mode&0o777==0o600
        assert run(dict(action='disconnect',target='drive'))['disconnected']
        assert not run({'action':'status'})['calendar']
    print('Simulated Google consent, partial grants, private storage and grouped disconnection passed.')

    import accounts
    config=json.loads(fixture.read_text())
    config['installed']['redirect_uris']=['http://localhost:1']
    fixture.write_text(json.dumps(config))
    old=Path(home)/'previous.json'
    email_scope=accounts.prefix+'gmail.modify'
    old.write_text(json.dumps({**config['installed'],'refresh_token':'fixture','scopes':[email_scope]}))
    request.update(target='gmail')
    with patch.object(accounts,'previous_signin',old), \
            patch('google_auth_oauthlib.flow.InstalledAppFlow.run_local_server') as browser, \
            patch.object(Credentials,'refresh',autospec=True) as refresh, \
            patch('googleapiclient.discovery.build') as build:
        assert accounts.options(fixture)=={'fixed':True,'available':['gmail']}
        from urllib.parse import parse_qs,urlsplit
        with patch('accounts.webbrowser.open',return_value=True) as launch, \
             patch('accounts.shutil.which',return_value='/usr/bin/zenity'), \
             patch('accounts.subprocess.run') as dialog, \
             patch('google_auth_oauthlib.flow.Flow.fetch_token') as exchange:
            dialog.return_value.returncode=0
            dialog.return_value.stdout='http://localhost:1/?state=wrong&code=test'
            assert 'error' in run(request)
            exchange.assert_not_called()
            uri=urlsplit(launch.call_args.args[0])
            query=parse_qs(uri.query)
            assert uri.hostname=='accounts.google.com'
            assert query['redirect_uri']==['http://localhost:1'] and query['code_challenge_method']==['S256']
            assert 'client_secret' not in query
            dialog.return_value.stdout='http://localhost:1/?state=wrong&code=test'
            def response(*args,**kwargs):
                state=parse_qs(urlsplit(launch.call_args.args[0]).query)['state'][0]
                return MagicMock(returncode=0,stdout='http://localhost:1/?code=test&state='+state)
            dialog.side_effect=response
            with patch('google_auth_oauthlib.flow.Flow.credentials',Credentials('fixture',refresh_token='example',scopes=[email_scope])):
                assert 'message' in run(request)
                exchange.assert_called_once_with(code='test')
                run(dict(action='disconnect',target='gmail'))
        browser.assert_not_called()
        refresh.assert_not_called()
        request.update(reuse=True)
        profile=build.return_value.users.return_value.getProfile
        profile.return_value.execute.side_effect=RuntimeError()
        assert 'error' in run(request) and not grant('gmail').exists()
        profile.return_value.execute.side_effect=None
        assert 'message' in run(request)
        profile.assert_called_with(userId='me',fields='historyId')
        assert refresh.call_args.args[0].scopes==[email_scope]
        assert not grant('gmail_alerts').exists()
        assert run(dict(action='disconnect',target='gmail'))['disconnected']
        assert old.exists()
    print('Fixed redirect guarded. Simulated reuse, Gmail verification, failures and disconnect passed.')
