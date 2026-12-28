"""Exercise the packaged engine and its run API with a deterministic model transport."""
import asyncio
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from unittest.mock import AsyncMock, patch

runtime = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(runtime / "engine"))
temporary = TemporaryDirectory(prefix="robin-live-engine-test-")
home = Path(temporary.name)
os.environ.update(
    HERMES_HOME=str(home),
    HERMES_RUNTIME_DIR=str(runtime / "tools"),
    HERMES_EXEC_ASK="1",
    API_SERVER_KEY="robin-fixture-gateway-key-only",
    API_SERVER_MODEL_NAME="robin-agent",
    API_SERVER_PORT="8643",
    ROBIN_CUSTOM_API_KEY="fake-custom-provider-key",
)
import hermes_bootstrap  # noqa: E402,F401
from aiohttp.test_utils import make_mocked_request  # noqa: E402
from gateway.config import Platform, load_gateway_config  # noqa: E402
from gateway.platforms.api_server import APIServerAdapter  # noqa: E402
from hermes_cli.runtime_provider import resolve_runtime_provider  # noqa: E402
import httpx  # noqa: E402

config_file = home / "config.yaml"
model_calls = []
fixture = home / "fixture.txt"
fixture.write_text("robin-file-fixture\n")
(home / "SOUL.md").write_text("You are Robin Agent. This is the Robin identity fixture.\n")


def configure(model, *, provider="custom:robin-endpoint", base="http://127.0.0.1:19281/v1"):
    config_file.write_text(json.dumps({
        "model": {"provider": provider, "base_url": base, "default": model, "context_length": 131072},
        "custom_providers": [{
            "name": "robin-endpoint", "base_url": base,
            "key_env": "ROBIN_CUSTOM_API_KEY", "models": [model],
        }] if provider == "custom:robin-endpoint" else [],
        "gateway": {"multiplex_profiles": False, "platforms": {"api_server": {"enabled": True}}},
        "fallback_providers": [],
        "agent": {"max_turns": 8},
        "approvals": {"mode": "manual"},
        "memory": {"memory_enabled": True, "user_profile_enabled": True},
        "auxiliary": {"title_generation": {"enabled": False}},
    }))


def provider_routes():
    for provider, base, key, model, expected_base in [
        ("custom", "http://127.0.0.1:11434/v1", "", "llama3.2:3b", "http://127.0.0.1:11434/v1"),
        ("ollama-cloud", "", "OLLAMA_API_KEY", "gpt-oss:120b", "https://ollama.com/v1"),
        ("custom", "https://api.openai.com/v1", "OPENAI_API_KEY", "gpt-4.1", "https://api.openai.com/v1"),
        ("anthropic", "", "ANTHROPIC_API_KEY", "claude-sonnet-4-5", "https://api.anthropic.com"),
        ("custom:robin-endpoint", "http://127.0.0.1:19281/v1", "ROBIN_CUSTOM_API_KEY", "model-first",
         "http://127.0.0.1:19281/v1"),
    ]:
        fake = f"fixture-{model}-not-a-credential"
        with patch.dict(os.environ, {key: fake} if key else {}):
            configure(model, provider=provider, base=base)
            actual = resolve_runtime_provider()
            assert actual["base_url"] == expected_base, (provider, actual["base_url"])
            if key:
                assert actual["api_key"] == fake, provider


def mock_model(self, request, *args, **kwargs):
    if request.url.host != "127.0.0.1" or request.url.port not in (19281, 19282):
        raise httpx.ConnectError("External services are outside this fixture.", request=request)
    if request.method == "GET":
        return httpx.Response(200, json={"object": "list", "data": []}, request=request)
    assert request.url.path == "/v1/chat/completions"
    payload = json.loads(request.read())
    messages = payload["messages"]
    model_calls.append((request.url.port, payload["model"], messages))
    user = next(item["content"] for item in reversed(messages) if item["role"] == "user")
    last = messages[-1]
    tool = None
    answer = None
    if last["role"] == "tool":
        answer = "Tool returned: " + last["content"][:600]
    elif "robin-read-fixture" in user:
        tool = ("read_file", {"path": str(fixture)})
    elif "robin-save-memory" in user:
        tool = ("memory", {"action": "add", "target": "user", "content": "Robin test preference: apricots."})
    elif "robin-approval-fixture" in user:
        # The test denies this command. Its target is a disposable fixture.
        tool = ("terminal", {"command": f"chmod 777 {fixture}"})
    else:
        answer = "Robin identity fixture answered on " + payload["model"]

    message = {"role": "assistant", "content": answer}
    reason = "stop"
    if tool:
        reason = "tool_calls"
        name, arguments = tool
        function = {"name": name, "arguments": json.dumps(arguments)}
        message["tool_calls"] = [{"id": "call_fixture", "type": "function", "function": function}]
    if not payload.get("stream"):
        return httpx.Response(200, json={
            "id": "reply-fixture", "object": "chat.completion", "created": 1, "model": payload["model"],
            "choices": [{"index": 0, "finish_reason": reason, "message": message}],
            "usage": {"prompt_tokens": 25, "completion_tokens": 12, "total_tokens": 37},
        }, request=request)
    delta = dict(message)
    if tool:
        delta["tool_calls"] = [{"index": 0, **message["tool_calls"][0]}]
    chunks = [
        {"choices": [{"index": 0, "delta": delta, "finish_reason": None}]},
        {"choices": [{"index": 0, "delta": {}, "finish_reason": reason}]},
    ]
    stream = "".join("data: " + json.dumps({
        "id": "reply-fixture", "object": "chat.completion.chunk", "created": 1,
        "model": payload["model"], **chunk,
    }) + "\n\n" for chunk in chunks) + "data: [DONE]\n\n"
    return httpx.Response(200, content=stream.encode(), headers={"Content-Type": "text/event-stream"}, request=request)


async def api(handler, url, body=None, *, run_id=None, method="POST"):
    req = make_mocked_request(method, url, headers={"Authorization": "Bearer " + os.environ["API_SERVER_KEY"]},
                              match_info={"run_id": run_id} if run_id else {})
    if body is not None:
        req.json = AsyncMock(return_value=body)
    response = await asyncio.wait_for(handler(req), timeout=10)
    return response.status, json.loads(response.body)


async def admit(adapter, prompt):
    status, result = await api(adapter._handle_runs, "/v1/runs", {
        "input": prompt, "session_id": "robin-engine-fixture", "instructions": (home / "SOUL.md").read_text(),
    })
    assert status == 202, result
    return result["run_id"]


async def wait_status(adapter, run_id, expected):
    # Windows may cold-start Git Bash and a fresh Python environment while Defender scans it.
    deadline = asyncio.get_running_loop().time() + (60 if sys.platform == 'win32' else 15)
    while asyncio.get_running_loop().time() < deadline:
        code, result = await api(adapter._handle_get_run, f"/v1/runs/{run_id}", method="GET", run_id=run_id)
        assert code == 200, result
        if result["status"] in expected:
            return result
        if result["status"] in {"failed", "cancelled", "completed", "interrupted"}:
            raise AssertionError(result)
        await asyncio.sleep(0.1)
    raise AssertionError(result)


def adapter():
    platform = load_gateway_config().platforms[Platform.API_SERVER]
    assert platform.enabled and platform.extra["port"] == 8643
    return APIServerAdapter(platform)


async def event_loop_tick():
    # Keep executor completions observable in restricted sandboxes that block self-pipe writes.
    while True:
        await asyncio.sleep(0.02)


async def run_tests():
    asyncio.create_task(event_loop_tick())
    configure("model-first")
    original = adapter()
    print('Testing real engine tools…', flush=True)
    run = await admit(original, "robin-read-fixture")
    result = await wait_status(original, run, {"completed"})
    assert "robin-file-fixture" in result["output"], result
    print("Testing real engine memory…", flush=True)
    run = await admit(original, "robin-save-memory")
    await wait_status(original, run, {"completed"})
    assert "apricots" in (home / "memories" / "USER.md").read_text()
    run = await admit(original, "robin-approval-fixture")
    waiting = await wait_status(original, run, {"waiting_for_approval"})
    approval = waiting["approval"]
    code, decision = await api(original._handle_run_approval, f"/v1/runs/{run}/approval", {
        "choice": "deny", "request_id": approval["request_id"],
        "execution_generation": approval.get("execution_generation"),
    }, run_id=run)
    assert code == 200, decision
    await wait_status(original, run, {"completed"})
    assert fixture.exists()
    assert (fixture.stat().st_mode & 0o777) != 0o777
    run = await admit(original, "robin-approval-fixture")
    await wait_status(original, run, {"waiting_for_approval"})
    code, stopped = await api(original._handle_stop_run, f"/v1/runs/{run}/stop", {}, run_id=run)
    assert code in (200, 202), stopped
    await wait_status(original, run, {"cancelled"})
    assert fixture.exists()
    assert (fixture.stat().st_mode & 0o777) != 0o777
    await original.disconnect()

    configure("model-second", base="http://127.0.0.1:19282/v1")
    restarted = adapter()
    run = await admit(restarted, "robin-restart-fixture")
    result = await wait_status(restarted, run, {"completed"})
    assert "model-second" in result["output"], result
    assert result["runtime"]["model"] == "model-second" and result["runtime"]["provider"] == "custom", result
    second = [(port, messages) for port, model, messages in model_calls if model == "model-second"]
    assert second and all(port == 19282 for port, _ in second)
    assert "robin-read-fixture" in json.dumps(second[-1][1])
    assert "Robin identity fixture" in json.dumps(second[-1][1])
    assert "apricots" in (home / "memories" / "USER.md").read_text()
    await restarted.disconnect()


with patch.object(httpx.Client, "send", mock_model):
    provider_routes()
    loop = asyncio.new_event_loop()
    try:
        loop.run_until_complete(run_tests())
    finally:
        tasks = asyncio.all_tasks(loop)
        for task in tasks:
            task.cancel()
        if tasks:
            loop.run_until_complete(asyncio.gather(*tasks, return_exceptions=True))
        loop.close()
        if sys.platform == "win32":
            import hermes_logging
            import logging
            hermes_logging.release_profile_log_handlers(home)
            logging.shutdown()
print("Engine integration passed: provider routes, tools, approval, cancellation, identity, and persisted context.")
