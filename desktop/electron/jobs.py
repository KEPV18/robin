"""One change to the engine's own list of repeating tasks, without a model in between. JSON in, JSON out."""
import io
import json
import os
import sys
from contextlib import redirect_stdout
from pathlib import Path

ACTIONS = {"create", "update", "pause", "resume", "remove", "run"}


def main():
    request = json.loads(sys.stdin.readline())
    home, engine = request["home"], request["engine"]
    os.environ.update(HERMES_HOME=home, ROBIN_AGENT_HOME=home)
    sys.path.insert(0, str(Path(engine)))
    values = {k: request[k] for k in ("action", "job_id", "schedule", "name", "prompt") if request.get(k)}
    if values.get("action") not in ACTIONS:
        return {"error": "Unknown action."}
    # The engine may print while it loads; only the answer may reach Robin.
    with redirect_stdout(io.StringIO()):
        import hermes_bootstrap  # noqa: F401
        from tools.cronjob_tools import cronjob
        if values["action"] == "create":
            values["deliver"] = "local"
        answer = json.loads(cronjob(**values))
    if answer.get("error") or answer.get("success") is False:
        return {"error": str(answer.get("error") or "The engine refused it.")[:300]}
    return {"done": True, "id": answer.get("job_id") or (answer.get("job") or {}).get("job_id") or values.get("job_id")}


if __name__ == "__main__":
    try:
        result = main()
    except Exception as error:  # noqa: BLE001
        result = {"error": f"{type(error).__name__}: {error}"[:300]}
    print(json.dumps(result))
