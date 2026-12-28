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
    sys.path.insert(0, str(Path(os.getenv('ROBIN_TEST_APP', Path(__file__).resolve().parents[1])) / 'desktop/electron'))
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
        if sys.platform=='win32':
            assert grant('drive').read_text().startswith('ROBIN-DPAPI-1:')
            assert 'fixture' not in grant('drive').read_text()
        else:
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
        write={'request':{'$ref':'X'},'parameters':{'spreadsheetId':{},'range':{}}}
        assert accounts.request_body(write,{'spreadsheetId':'s','valueInputOption':'RAW','data':[1]})=={'spreadsheetId':'s','body':{'valueInputOption':'RAW','data':[1]}}
        assert accounts.request_body(write,{'range':'A1','body':{'a':1}})=={'range':'A1','body':{'a':1}}
        assert accounts.request_body({'parameters':{}},{'odd':1})=={'odd':1}
        # An uploaded .xlsx: the Sheets API answers 400, and the file itself is read from Drive.
        import io,zipfile
        main='xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
        packed=io.BytesIO()
        with zipfile.ZipFile(packed,'w') as book:
            book.writestr('xl/workbook.xml',f'<workbook {main} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="KPI" sheetId="3" r:id="a"/></sheets></workbook>')
            book.writestr('xl/_rels/workbook.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="a" Target="worksheets/sheet1.xml"/></Relationships>')
            book.writestr('xl/sharedStrings.xml',f'<sst {main}><si><t>Quality</t></si></sst>')
            book.writestr('xl/styles.xml',f'<styleSheet {main}><cellXfs><xf numFmtId="0"/><xf numFmtId="9"/><xf numFmtId="14"/></cellXfs></styleSheet>')
            book.writestr('xl/worksheets/sheet1.xml',f'<worksheet {main}><sheetData><row r="2"><c r="A2" t="s"><v>0</v></c><c r="C2" s="1"><v>0.95</v></c><c r="D2" s="2"><v>46007</v></c></row><row r="60"><c r="A60"><v>7</v></c></row></sheetData></worksheet>')
        failure.resp=MagicMock(status=400)
        files=build.return_value.files.return_value
        files.get.return_value.execute.return_value=dict(name='IPM.xlsx',size='900',mimeType='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        files.get_media.return_value.execute.return_value=packed.getvalue()
        result=run(preview)
        assert result['values']==[[],['Quality','','95%','2025-12-16']] and result['more'] and result['gid']==3,result
        result=run(dict(preview,page=1))
        assert result['values'][-1]==['7'] and not result['more'] and result['area']=="'KPI'!A51:Z60",result
        files.get.return_value.execute.return_value=dict(name='x.pdf',size='900',mimeType='application/pdf')
        assert 'another type' in run(preview)['error']
        print('Simulated Excel file on Drive passed.')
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
