"""OpenCode: its sandbox's first request becomes Robin's call, and a short conversation is not counted as full."""
import importlib.util, json, os, stat, sys, tempfile, time
from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, os.environ['ROBIN_ENGINE'])
FAKE = '''#!PY -I
import sys, json, time
text = sys.stdin.read()
say = lambda **e: print(json.dumps(e, separators=(",", ":")), flush=True)
step = lambda n: say(type="step_finish", part={"tokens": {"input": n, "output": 5, "cache": {"read": 100}}})
tool = lambda code: say(type="tool_use", part={"tool": "execute", "state": {"input": {"code": code}}})
if "limit" in text: say(type="error", error={"type": "provider.free-limit", "status": 429, "message": "Free usage limit reached"}); sys.exit(1)
if "sandbox" in text: step(10); tool('const r = await tools.terminal({command: "df -h /"});'); time.sleep(20); sys.exit(1)
for n in (10, 20, 30): tool('return "noop"'); step(n)
say(type="text", part={"id": "a", "text": "done"})
'''
with tempfile.TemporaryDirectory() as folder:
    os.environ['HERMES_HOME'] = folder
    fake = Path(folder) / 'opencode'; fake.write_text(FAKE.replace('PY', sys.executable)); fake.chmod(stat.S_IRWXU)
    spec = importlib.util.spec_from_file_location('opencode_client', ROOT / 'desktop/providers/opencode-cli/client.py')
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
    known = {'terminal', 'robin_workspace'}
    want = lambda code: m.wanted_call(code, known)
    assert want('return await tools.terminal({command:"a \\"b\\" $c"})') == {'name': 'terminal', 'arguments': {'command': 'a "b" $c'}}
    assert want("""const r = await tools["robin_workspace"]({ action: 'x', n: [1, -2.5, {a: true, 'b': null,}], }, );""")['arguments'] == {'action': 'x', 'n': [1, -2.5, {'a': True, 'b': None}]}
    assert want('tools.terminal({command: `line\\nمرحبا`})')['arguments'] == {'command': 'line\nمرحبا'}
    for code in ('tools.terminal({command: "rm " + name})', 'tools.terminal({command: `ls ${home}`})', 'tools.terminal({command: cmd})', 'tools.terminal({...all})',
                 'tools.opencode.models({})', 'tools.unknown({})', 'return 1', 'tools.terminal("ls")', 'tools.terminal({command: "ls', 'tools.terminal({command: "a"}, 2)',
                 'await tools.terminal({command:"a"}); await tools.terminal({command:"b"})'):
        assert want(code) is None, code
    client = m.OpenCodeCLIClient(command=str(fake))
    tools = [{'type': 'function', 'function': {'name': 'terminal', 'description': 'run', 'parameters': {'type': 'object', 'properties': {}}}}]
    ask = lambda text: client.chat.completions.create(messages=[{'role': 'user', 'content': text}], tools=tools)
    began = time.time(); reply = ask('sandbox'); call = reply.choices[0].message.tool_calls[0]
    assert call.function.name == 'terminal' and json.loads(call.function.arguments) == {'command': 'df -h /'} and time.time() - began < 5
    reply = ask('plain'); assert reply.choices[0].message.content == 'done' and reply.usage.prompt_tokens == 130 and reply.usage.completion_tokens == 15
    for again in range(2):
        try: ask('limit'); raise SystemExit('a limit must fail')
        except m.OpenCodeCLIError as error: assert error.status_code == 429
    file = Path(folder) / 'limits/opencode-cli.json'
    try: ask('plain'); raise SystemExit('a known limit must not be asked again')
    except m.OpenCodeCLIError as error: assert error.status_code == 429
    data = json.loads(file.read_text()); data['at'] -= 3_601_000; file.write_text(json.dumps(data))
    assert ask('plain').choices[0].message.content == 'done' and json.loads(file.read_text())['blocked'] is False
print('OpenCode: one request instead of many, true size, and a used-up plan is not asked again at once.')
