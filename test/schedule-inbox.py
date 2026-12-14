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
