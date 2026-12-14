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
        'client_id':'example.invalid','client_secret':'fixture','redirect_uris':['http://localhost']}}))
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
    email_scope=accounts.prefix+'gmail.modify'
    request.update(target='gmail')
    with patch('google_auth_oauthlib.flow.InstalledAppFlow.run_local_server') as browser, \
            patch('googleapiclient.discovery.build') as build:
        assert not accounts.desktop_config(fixture)
        assert 'error' in run(request)
        browser.assert_not_called()
        config['installed']['redirect_uris']=['http://localhost']
        fixture.write_text(json.dumps(config))
        browser.return_value=Credentials('fixture',refresh_token='example',scopes=[email_scope])
        profile=build.return_value.users.return_value.getProfile
        profile.return_value.execute.side_effect=RuntimeError()
        assert 'error' in run(request) and not grant('gmail').exists()
        profile.return_value.execute.side_effect=None
        assert 'message' in run(request)
        profile.assert_called_with(userId='me',fields='historyId')
        assert browser.call_args.kwargs['host']=='127.0.0.1' and browser.call_args.kwargs['port']==0
        assert not grant('gmail_alerts').exists()
        assert run(dict(action='disconnect',target='gmail'))['disconnected']
        assert accounts.desktop_config(Path(home)/'google_client_secret.json')
        complete=[key for key in accounts.services if key!='gmail_alerts']
        scopes=[accounts.prefix+accounts.services[key][1] for key in complete]
        browser.reset_mock()
        browser.return_value=Credentials('fixture',refresh_token='example',client_id='fixture',client_secret='fixture',scopes=scopes,granted_scopes=scopes)
        assert 'message' in run(dict(request,target=complete))
        browser.assert_called_once()
        status=run({'action':'status'})
        assert all(status[key] for key in complete) and not status['gmail_alerts']
        preview=dict(action='sheetPreview',key='fake-sheet-id',gid='24')
        sheets=build.return_value.spreadsheets.return_value
        sheets.get.return_value.execute.return_value={'properties':{'title':'Book'},'sheets':[
           {'properties':{'title':'First','sheetId':1}},
           {'properties':{'title':"Rob's sheet",'sheetId':24,'gridProperties':{'rowCount':60}}}]}
        values=sheets.values.return_value.get
        values.return_value.execute.return_value={'values':[['<script>','Data'],['x'*400,0]]}
        result=run(preview)
        assert result['area']=="'Rob''s sheet'!A1:Z50" and result['more']
        assert len(result['values'][1][0])==300 and result['values'][1][1]=='0'
        assert 'fixture' not in json.dumps(result)
        values.return_value.execute.return_value={}
        result=run(dict(preview,page=1))
        assert not result['values'] and not result['more'] and result['area'].endswith('A51:Z60')
        assert 'error' in run(dict(preview,gid='999'))
        failure=Exception('private')
        failure.resp=MagicMock(status=403)
        values.return_value.execute.side_effect=failure
        assert 'refused' in run(preview)['error'] and 'private' not in str(run(preview))
        print('Simulated Sheets preview, worksheet selection, paging, empty range and access denial passed.')
        assert run(dict(action='disconnect',target='drive'))['disconnected']
    import webbrowser
    with patch('webbrowser.get') as launcher:
        launcher.return_value.open.return_value=False
        try:
            accounts.SignInBrowser().open('sensitive-url')
            raise AssertionError('Failed launch ignored')
        except webbrowser.Error:
            pass
        launcher.return_value.open.return_value=True
        assert accounts.SignInBrowser().open('sensitive-url')
        assert 'sensitive-url' not in (accounts.root/'sign-in.log').read_text()
    print('One simulated sign-in for all services, separate alerts, private browser log passed.')
    assert 'keep' not in accounts.services
    assert len(complete)==13
    print('Fixed redirect guarded. Simulated OAuth, Gmail verification, failures and disconnect passed.')
