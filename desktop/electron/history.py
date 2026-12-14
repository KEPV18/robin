"""Read only conversational text. Never export tool payloads or private reasoning."""
import json
import os
from pathlib import Path
import re
import sqlite3
import sys

VALID=re.compile(r'[a-zA-Z0-9_-]{1,100}')


def clean(text):
    text=re.split(r'\n+\[(?:English Coach for this turn|Use the robin_workspace|For live screen|Morning briefing|The supplied link|Verify the intended project)',text)[0]
    text=re.sub(r'(?i)(?:bearer\s+|(?:api[_ -]?key|token|password)\s*[:=]\s*)\S+|(?:sk-|ghp_|github_pat_|AIza)[\w-]{15,}|data:image/\S+', '[redacted]', text)
    return text.strip()


def history(root,req):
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


if __name__=='__main__':
    print(json.dumps(history(Path(os.environ['ROBIN_AGENT_HOME']),json.load(sys.stdin))))
