"""Start the packaged upstream entry point in Robin's private runtime."""
import ctypes
import logging
import os
import re
from pathlib import Path
import sys

root = Path(__file__).resolve().parent
sys.path.insert(0, str(root / "engine"))
os.environ["HERMES_RUNTIME_DIR"] = str(root / "tools")
if sys.platform == "linux" and sys.argv[1:3] == ["gateway", "run"]:
    parent = os.getppid()
    libc = ctypes.CDLL(None)
    # Terminate the gateway if its owning Robin server is killed.
    if libc.prctl(1, 15, 0, 0, 0) != 0 or os.getppid() != parent or parent == 1:
        sys.exit("Robin Agent lost its server process.")

original_record = logging.getLogRecordFactory()
branding = re.compile(r"\bhermes(?:[\s_-]+agent)?\b", re.IGNORECASE)
secrets = [
    value for name, value in os.environ.items()
    if name.endswith(("_KEY", "_TOKEN", "_SECRET", "_PASSWORD"))
    and not name.startswith("ROBIN_") and len(value) >= 4
]
secrets.extend([os.environ.get("ROBIN_CUSTOM_API_KEY", "")] if os.environ.get("ROBIN_CUSTOM_API_KEY") else [])


def robin_record(*args, **kwargs):
    record = original_record(*args, **kwargs)
    if record.name.startswith("hermes"):
        record.name = "robin_agent" + record.name[len("hermes"):]
    message = record.getMessage()
    for secret in secrets:
        message = message.replace(secret, "[redacted]")
    # The API server delivers approvals over SSE and the HTTP /approval route; its missing
    # send() only triggers a harmless text-fallback warning, so don't fill errors.log with it.
    if ("Exec approval text prompt send (success=False" in message
            and "API server uses HTTP request/response, not send()" in message):
        record.levelno = logging.DEBUG
        record.levelname = "DEBUG"
    record.msg = branding.sub("Robin Agent", message)
    record.args = ()
    return record


logging.setLogRecordFactory(robin_record)

import hermes_bootstrap  # noqa: E402,F401

if sys.argv[1:] == ["--robin-catalog"]:
    import json
    from providers import list_providers

    catalog = []
    for profile in list_providers():
        auth = profile.auth_type
        catalog.append(dict(
            id=profile.name,
            label=profile.display_name or profile.name,
            key=next((v for v in profile.env_vars if v.endswith(("_API_KEY", "_TOKEN", "_KEY"))), None)
            if auth == "api_key" else None,
            login=auth.startswith("oauth"),
        ))
    print(json.dumps({"providers": catalog}))
else:
    # Robin's server reads config.yaml as JSON, which is also valid YAML. The engine writes plain YAML when
    # the owner picks "Always allow", and every later request failed on it.
    from hermes_cli import config as settings
    write_settings = settings.save_config

    def save_config(*args, **kwargs):
        import json
        from hermes_yaml import safe_load
        result = write_settings(*args, **kwargs)
        path = Path(settings.get_config_path())
        fresh = path.with_name(path.name + ".robin")
        try:
            text = json.dumps(safe_load(path.read_text("utf-8")), ensure_ascii=False) + "\n"
            with open(os.open(fresh, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as file:
                file.write(text)
            os.replace(fresh, path)
        except (OSError, TypeError, ValueError):
            fresh.unlink(missing_ok=True)
        return result

    settings.save_config = save_config
    from hermes_cli.main import main
    if sys.argv[1:3] == ["gateway", "run"]:
        # Robin shows one answer per request. A helper's late result would be saved but never shown,
        # so helpers finish inside the request that started them.
        from gateway import session_context
        session_context.session_history_delivery_supported = lambda: False
        # Robin's own desktop tool is used all day. Behind the engine's tool search it costs two more
        # steps, and small models get lost in them.
        from tools import deferral
        deferrable = deferral.is_deferrable_tool_name
        deferral.is_deferrable_tool_name = lambda name, *rest: name != "robin_workspace" and deferrable(name, *rest)
        # Robin already tells the owner when a restart cut a request off, and it has no "discard" button.
        # Without this the whole conversation stays locked with "unknown_execution".
        from gateway import session_unattended_unknown as lost
        unattended = lost.is_unattended
        lost.is_unattended = lambda row: row.get("principal_id") == "api" or unattended(row)
    sys.argv[0] = "robin"
    sys.exit(main())
