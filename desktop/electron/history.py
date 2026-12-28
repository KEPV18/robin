"""Read only conversational text. Never export tool payloads or private reasoning."""
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import tempfile
import uuid

VALID=re.compile(r'[a-zA-Z0-9_-]{1,100}')


def clean(text):
    text=re.split(r'\n+\[(?:English Coach for this turn|Use the robin_workspace|For live screen|Morning briefing|The supplied link|Verify the intended project)',text)[0]
    text=re.sub(r'(?i)(?:bearer\s+|(?:api[_ -]?key|token|password)\s*[:=]\s*)\S+|(?:sk-|ghp_|github_pat_|AIza)[\w-]{15,}|data:image/\S+', '[redacted]', text)
    return text.strip()


def agent_history(root,req):
    key=req.get('id')
    if key is not None and not VALID.fullmatch(key):
        raise ValueError()
    path=root/'state.db'
    if not path.is_file():
        return []
    with sqlite3.connect(path.as_uri()+'?mode=ro',uri=True,timeout=2) as db:
        if key is None:
            rows=db.execute("""SELECT session_id,MAX(timestamp),COUNT(*),
                (SELECT content FROM messages u WHERE u.session_id=m.session_id AND u.role='user'
                 ORDER BY u.id LIMIT 1) FROM messages m
                WHERE role='user' AND session_id GLOB 'robin-*'
                GROUP BY session_id ORDER BY MAX(timestamp) DESC""")
            return [dict(id=k[6:],at=int(at*1000),count=count,title=clean(title or '')[:85])
                    for k,at,count,title in rows if VALID.fullmatch(k[6:])]
        rows=db.execute("""SELECT role,content,timestamp FROM messages WHERE session_id=?
               AND role IN ('user','assistant') AND typeof(content)='text' AND length(content)>0
               ORDER BY id""",('robin-'+key,))
        return [dict(role=role,text=clean(text),at=int(at*1000)) for role,text,at in rows
                if not text.startswith('[{"type":')]


def merged(root,req):
    rows=agent_history(root,req)
    local=root/'local-turns.jsonl'
    if not local.is_file():
        return rows
    key=req.get('id')
    sessions={row['id']:row for row in rows} if key is None else {}
    with local.open() as stream:
        for line in stream:
            try:
                row=json.loads(line)
                session=row['id']
                at=int(row['at'])
                if key is None:
                    item=sessions.setdefault(session,dict(id=session,title=clean(row['prompt'])[:85],count=0,at=at))
                    item['at']=max(item['at'],at)
                    item['count']+=1
                elif key==session:
                    rows.extend([dict(role='user',at=at,text=clean(row['prompt'])),
                                 dict(role='assistant',at=at,text=clean(row['reply']))])
            except (ValueError,KeyError,TypeError):
                continue
    return sorted(sessions.values() if key is None else rows,key=lambda r:r['at'],reverse=key is None)


def save(path, data):
    # Windows cannot replace or unlink the temporary file while our own handle is open.
    fd, name = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as tmp:
            tmp.write(data)
            tmp.flush()
            os.fsync(tmp.fileno())
        os.replace(name, path)
    finally:
        Path(name).unlink(missing_ok=True)


def remove_chat(root, key, runtime):
    local=root/'local-turns.jsonl'
    if local.exists():
        lines=local.read_bytes().splitlines(keepends=True)
        def belongs(line):
            try:
                return json.loads(line).get('id')==key
            except (ValueError, AttributeError):
                return False
        remaining=b''.join(line for line in lines if not belongs(line))
    if agent_history(root,{'id':key}):
        os.environ['HERMES_HOME']=str(root)
        sys.path.insert(0,str(runtime/'engine'))
        from hermes_state import SessionDB
        db=SessionDB(root/'state.db')
        try:
            if not db.delete_session('robin-'+key, sessions_dir=root/'sessions', exclude_active_write_guards=True):
                raise RuntimeError('Session changed')
        finally:
            db.close()
    if local.exists():
        save(local,remaining)
    (root/('usage-'+key+'.json')).unlink(missing_ok=True)


COUNTERS=('input_tokens','cache_read_tokens','cache_write_tokens','output_tokens','reasoning_tokens','api_call_count')


def counts(row):
    values={k:int(row[k] or 0) if row else 0 for k in COUNTERS}
    values['total']=sum(values[k] for k in COUNTERS[:4])
    return values


def usage(root,req):
    key=req.get('id')
    if not isinstance(key,str) or not VALID.fullmatch(key):
        raise ValueError()
    sid='robin-'+key
    path=root/'state.db'
    journal=root/('usage-'+key+'.json')
    report={'counts':counts(None),'models':[],'tools':[],'turns':[],'hasSession':False}
    if not path.is_file():
        return {'cursor':0,'counts':counts(None)} if req['action']=='baseline' else report
    with sqlite3.connect(path.as_uri()+'?mode=ro',uri=True,timeout=2) as db:
        db.row_factory=sqlite3.Row
        db.execute('BEGIN')
        row=db.execute('SELECT '+','.join(COUNTERS)+' FROM sessions WHERE id=?',(sid,)).fetchone()
        report['counts']=counts(row)
        report['hasSession']=row is not None
        if req['action']=='baseline':
            cursor=db.execute('SELECT COALESCE(MAX(id),0) FROM messages WHERE session_id=?',(sid,)).fetchone()[0]
            return {'cursor':cursor,'counts':report['counts']}
        entries=json.loads(journal.read_text()) if journal.exists() else {}
        if req['action']=='record':
            start=req['baseline']
            turns=db.execute("SELECT id FROM messages WHERE session_id=? AND role='user' AND id>? LIMIT 2",
                             (sid,start['cursor'])).fetchall()
            delta={k:val-start['counts'][k] for k,val in report['counts'].items()}
            if len(turns)!=1 or min(delta.values())<0 or not delta['total']:
                return {'recorded':False}
            entries[str(turns[0][0])]=delta
            save(journal,json.dumps(entries).encode())
            return {'recorded':True}
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_model_usage'").fetchone():
            for model in db.execute('SELECT model,billing_provider,task,'+','.join(COUNTERS)+
                                    ' FROM session_model_usage WHERE session_id=?',(sid,)):
                report['models'].append(dict(model=clean(model['model'] or 'Unknown model')[:96],
                    provider=clean(model['billing_provider'] or '')[:64],task=clean(model['task'] or '')[:64],
                    **counts(model)))
        report['tools']=[dict(name=clean(name or 'Other')[:64],calls=n) for name,n in db.execute(
            "SELECT tool_name,COUNT(*) FROM messages WHERE session_id=? AND role='tool' GROUP BY tool_name ORDER BY 2 DESC",(sid,))]
        if entries:
            for mid,at,text in db.execute("SELECT id,timestamp,content FROM messages WHERE session_id=? AND role='user' ORDER BY id DESC",(sid,)):
                if str(mid) in entries:
                    report['turns'].append(dict(at=int(at*1000),title=clean(text or '')[:80],counts=entries[str(mid)]))
    return report


def history(root,req,runtime=None):
    action=req.get('action','read')
    if action in ('baseline','record','usage'):
        return usage(root,req)
    key=req.get('id')
    if action=='read' and key is not None:
        return merged(root,req)
    path=root/'desktop-sessions.json'
    state=json.loads(path.read_text()) if path.exists() else {}
    labels=state.setdefault('labels',{})
    pinned=state.setdefault('pinned',[])
    items=merged(root,{})
    ids={item['id'] for item in items}
    if action=='read':
        for item in items:
            item['title']=labels.get(item['id'],item['title'])
            item['pinned']=item['id'] in pinned
        return sorted(items,key=lambda item:not item['pinned'])
    if not isinstance(key,str) or not VALID.fullmatch(key):
        raise ValueError()
    if action=='restore':
        current=state.get('active')
        if not current:
            current=key if key in ids or not items else items[0]['id']
        if not VALID.fullmatch(current):
            raise ValueError()
        state['active']=current
    elif action=='select' and key in ids:
        state['active']=key
    elif action=='new':
        state['active']=str(uuid.uuid4())
    elif key not in ids:
        raise ValueError()
    elif action=='rename':
        title=req['value'].strip()
        if not title or len(title)>80 or not title.isprintable():
            raise ValueError()
        labels[key]=title
    elif action=='pin' and isinstance(req.get('value'),bool):
        if key in pinned:
            pinned.remove(key)
        if req['value']:
            pinned.append(key)
    elif action=='delete' and req.get('value') is True:
        remove_chat(root,key,runtime or Path(__file__).resolve().parents[2]/'runtime')
        labels.pop(key,None)
        if key in pinned:
            pinned.remove(key)
        if state.get('active')==key:
            state['active']=next((item['id'] for item in items if item['id']!=key),str(uuid.uuid4()))
    else:
        raise ValueError()
    save(path,json.dumps(state).encode())
    active=state['active']
    title=labels.get(active) or next((i['title'] for i in items if i['id']==active),'')
    result={'active':active,'title':title}
    if action in ('restore','select','delete'):
        turns=merged(root,{'id':state['active']})
        result['last']=turns[-1]['text'] if turns else ''
    return result


if __name__=='__main__':
    print(json.dumps(history(Path(os.environ['ROBIN_AGENT_HOME']),json.load(sys.stdin))))
