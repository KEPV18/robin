"""The running Codex keeps a conversation open, sends only what is new, and falls back when it dies."""
import importlib, os, stat, sys, tempfile, types
from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, os.environ['ROBIN_ENGINE'])
FAKE = '''#!PY -I
import sys, json
if sys.argv[1] == "exec":
    sys.stdin.read()
    print(json.dumps({"type": "item.completed", "item": {"type": "agent_message", "text": "separate"}})); print(json.dumps({"type": "turn.completed", "usage": {}})); sys.exit()
say = lambda m: print(json.dumps(m), flush=True)
threads = 0
for line in sys.stdin:
    m = json.loads(line); i = m.get("id"); k = m.get("method"); p = m.get("params", {})
    if k == "initialize": say({"id": i, "result": {}})
    elif k == "thread/start": threads += 1; say({"id": i, "result": {"thread": {"id": "t%d" % threads}}})
    elif k == "turn/start":
        text = p["input"][0]["text"]; t = p["threadId"]
        if '"die"' in text: sys.exit()
        say({"id": i, "result": {"turn": {"id": "u"}}})
        say({"id": 99, "method": "item/commandExecution/requestApproval", "params": {"threadId": t}})
        if text == "broke":
            say({"method": "turn/completed", "params": {"threadId": t, "turn": {"status": "failed", "error": {"message": "Your workspace is out of credits."}}}}); continue
        answer = '<tool_call>{"name": "clock", "arguments": {"city": "Cairo"}}</tool_call>' if text == "time" else t + " got " + str(len(text.splitlines())) + " " + text[-60:]
        say({"method": "item/completed", "params": {"threadId": t, "item": {"type": "agentMessage", "text": answer}}})
        say({"method": "turn/completed", "params": {"threadId": t, "turn": {"status": "completed"}}})
'''
with tempfile.TemporaryDirectory() as folder:
    os.environ['HERMES_HOME'] = folder
    fake = Path(folder) / 'codex'
    fake.write_text(FAKE.replace('PY', sys.executable)); fake.chmod(stat.S_IRWXU)
    package = types.ModuleType('codex_cli'); package.__path__ = [str(ROOT / 'desktop/providers/codex-cli')]; sys.modules['codex_cli'] = package
    module = importlib.import_module('codex_cli.client')
    client = module.CodexCLIClient(command=str(fake))
    tools = [{'type': 'function', 'function': {'name': 'clock', 'description': 'time', 'parameters': {'type': 'object', 'properties': {}}}}]
    history = [{'role': 'system', 'content': 'You are Robin.'}]
    started = []
    call_codex = module._Server.call
    module._Server.call = lambda self, method, params, timeout=20: (started.append(params) if method == 'thread/start' else None, call_codex(self, method, params, timeout))[1]
    def ask(text=None):
        if text: history.append({'role': 'user', 'content': text})
        reply = client.chat.completions.create(messages=history, tools=tools).choices[0].message
        record = {'role': 'assistant', 'content': reply.content}
        if reply.tool_calls: record['tool_calls'] = [{'id': c.id, 'type': 'function', 'function': {'name': c.function.name, 'arguments': c.function.arguments}} for c in reply.tool_calls]
        history.append(record)
        return reply
    assert ask('hello').content == 't1 got 1 hello'
    # Locked, but the model is not told that Robin's tools are.
    assert started[0]['sandbox'] == 'read-only' and started[0]['config']['include_permissions_instructions'] is False
    client.close()  # the engine closes its client between turns; the conversation stays open
    assert ask('again').content == 't1 got 1 again'
    call = ask('time').tool_calls[0]
    history.append({'role': 'tool', 'tool_call_id': call.id, 'content': '16:05'})
    assert ask().content.startswith('t1 got 2 ') and '16:05' in history[-1]['content']
    history[0]['content'] += '\n\n' + module.MEMORY + '\nthe office is in Giza'
    assert ask('where').content.startswith('t1 got ')  # new memory does not restart the conversation
    assert ask('there').content == 't1 got 1 there'  # and is told once
    history[0]['content'] = 'You are Robin. Be brief.' + history[0]['content'][14:]
    assert 'Be brief' in ask('short').content or history[-1]['content'].startswith('t1 got ')  # new rules are told, not restarted
    history.extend([{'role': 'user', 'content': 'elsewhere'}, {'role': 'assistant', 'content': 'another model said this'}])
    assert ask('back').content.startswith('t1 got 4 ')  # only what it missed
    history[1]['content'] = 'changed'
    assert ask('more').content.startswith('t2 got')  # a rewritten history is sent whole
    try:
        ask('broke'); raise SystemExit('a missing credit must fail')
    except module.CodexCLIError as error:
        assert error.status_code == 429
    try: ask('again'); raise SystemExit('a known limit must not be asked again')
    except module.base.OpenCodeCLIError as error: assert error.status_code == 429
    history.pop(); history.pop(); (Path(folder) / 'limits/codex-cli.json').unlink()  # the plan is back
    history.append({'role': 'user', 'content': 'die'})
    assert ask().content == 'separate'
    module._Server.clear()
print('Running Codex: one conversation stays open, only new text is sent, limits and a dead process are handled.')
