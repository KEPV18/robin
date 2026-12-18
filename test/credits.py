"""A plan out of credits is left alone for three hours; any other limit is asked again after ten minutes."""
import json, os, sys, tempfile, time, types
from pathlib import Path

home = Path(tempfile.mkdtemp())
sys.modules['hermes_constants'] = types.SimpleNamespace(get_hermes_home=lambda: str(home))
for name in ('agent', 'agent.acp_openai_bridge'):
    sys.modules.setdefault(name, types.ModuleType(name))
bridge = sys.modules['agent.acp_openai_bridge']
for name in ('build_openai_tool_call', 'completion_to_stream_chunks', 'tool_specs_from_openai_tools'):
    setattr(bridge, name, lambda *a, **k: None)
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop/providers/opencode-cli'))
import client  # noqa: E402

(home / 'limits').mkdir()
def blocked(minutes, credits):
    (home / 'limits/codex-cli.json').write_text(json.dumps({'blocked': True, 'credits': credits, 'at': int((time.time() - minutes * 60) * 1000)}))
blocked(30, True); assert client.known_limit('codex-cli'), 'out of credits 30 min ago is still blocked'
blocked(200, True); assert client.known_limit('codex-cli') is None, 'after three hours it is asked again'
blocked(30, False); assert client.known_limit('codex-cli') is None, 'a rate limit is asked again after ten minutes'
blocked(5, False); assert client.known_limit('codex-cli'), 'but not before'
print('Codex out of credits waits three hours; other limits ten minutes.')
