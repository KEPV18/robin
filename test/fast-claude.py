"""A Claude conversation stays open: only new records are sent, whatever happened in between."""
import importlib, json, os, stat, sys, tempfile, types
from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, os.environ['ROBIN_ENGINE'])
FAKE = '''#!PY -I
import sys, json, os
a = sys.argv; new = "--session-id" in a; sid = a[a.index("--session-id" if new else "--resume") + 1]
log = os.path.join(os.path.dirname(a[0]), "log")
rules = open(a[a.index("--system-prompt-file") + 1]).read()
for line in sys.stdin:
    text = "\\n".join(b["text"] for b in json.loads(line)["message"]["content"])
    with open(log, "a") as f: f.write(json.dumps({"new": new, "sid": sid, "text": text, "rules": rules, "pid": os.getpid()}) + "\\n")
    last = text.splitlines()[-1]
    out = {"type": "result", "is_error": False, "result": "ok", "usage": {}}
    if "limit please" in last: out = {"type": "result", "is_error": True, "result": "limit", "api_error_status": 429}
    elif "use clock" in last: out["result"] = '<tool_call>{"name": "clock", "arguments": {}}</tool_call>'
    elif "invent" in last: out["result"] = '<tool_call>{"name": "clock", "arguments": {}}</tool_call> It is nine.'
    elif "broken" in last: out["result"] = '<tool_call>{"name": "nothing"}</tool_call>'
    print(json.dumps(out), flush=True)
'''
with tempfile.TemporaryDirectory() as folder:
    os.environ['HERMES_HOME'] = folder
    fake = Path(folder) / 'claude'; fake.write_text(FAKE.replace('PY', sys.executable)); fake.chmod(stat.S_IRWXU)
    package = types.ModuleType('claude_cli'); package.__path__ = [str(ROOT / 'desktop/providers/claude-cli')]; sys.modules['claude_cli'] = package
    module = importlib.import_module('claude_cli.client')
    client = module.ClaudeCLIClient(command=str(fake))
    tools = [{'type': 'function', 'function': {'name': 'clock', 'description': 'time', 'parameters': {'type': 'object', 'properties': {}}}}]
    history = [{'role': 'system', 'content': 'You are Robin.\nModel: one'}]
    log = lambda: [json.loads(x) for x in (Path(folder) / 'log').read_text().splitlines()]
    def ask(text=None):
        if text: history.append({'role': 'user', 'content': text})
        reply = client.chat.completions.create(model='m', messages=history, tools=tools).choices[0].message
        record = {'role': 'assistant', 'content': reply.content}
        if reply.tool_calls: record['tool_calls'] = [{'id': c.id, 'type': 'function', 'function': {'name': c.function.name, 'arguments': c.function.arguments}} for c in reply.tool_calls]
        history.append(record); return log()[-1]
    result = lambda: history.append({'role': 'tool', 'tool_call_id': history[-1]['tool_calls'][0]['id'], 'content': '16:05'})
    first = ask('hello'); assert first['new']
    second = ask('again'); assert second['text'] == 'again' and second['pid'] == first['pid']  # the same waiting process
    ask('use clock'); result(); assert '16:05' in ask()['text'] and not log()[-1]['text'].count('hello')
    history[0]['content'] = 'You are Robin.\nModel: two'  # what a switch to another model does
    told = ask('switched'); assert told['sid'] == first['sid'] and 'Model: two' in told['text'] and 'hello' not in told['text'] and 'Model: one' in told['rules']
    assert ask('once')['text'] == 'once'  # a change is told one time
    history.extend([{'role': 'user', 'content': 'elsewhere'}, {'role': 'assistant', 'content': 'another model answered'}])
    back = ask('back'); assert back['sid'] == first['sid'] and 'another model answered' in back['text'] and 'hello' not in back['text']
    try: ask('limit please'); raise SystemExit('a limit must fail')
    except module.ClaudeCLIError as error: assert error.status_code == 429
    history.pop()
    assert ask('after the limit')['sid'] == first['sid']
    module._Warm.clear()  # Robin restarts
    assert ask('after a restart')['sid'] == first['sid'] and log()[-1]['text'] == 'after a restart' and 'Model: one' in log()[-1]['rules']
    ask('invent'); result(); assert 'never happened' in ask()['text'] and log()[-1]['sid'] == first['sid']
    history[0]['content'] += '\n\n' + module.MEMORY + '\nthe office is in Giza'
    assert 'Giza' in ask('where')['text'] and ask('there')['text'] == 'there'
    assert len({item['sid'] for item in log()}) == 1, 'the conversation was sent again'
    history[1]['content'] = 'rewritten'
    assert ask('more')['sid'] != first['sid']  # only a rewritten history starts a new one
    module._Warm.clear()
print('Claude conversation: one session through tools, a model switch, a limit, a restart and new instructions.')
