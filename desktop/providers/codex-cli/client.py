"""OpenAI-shaped client over the Codex CLI.

One ``codex app-server`` stays running and keeps each conversation open, so a step sends only what is new.
If it cannot be used, the step runs through ``codex exec`` as before.

Same contract as the OpenCode client next door: Codex's own tools are switched off, the model only
*requests* Robin's tools through ``<tool_call>`` blocks, and Robin's engine runs them behind its
usual approvals. The sandbox stays read-only as a second lock.
"""
from __future__ import annotations

import atexit
import hashlib
import json
import logging
import os
import re
import queue
import subprocess
import tempfile
import threading
import time
from collections import OrderedDict
from pathlib import Path

from . import base  # the OpenCode client; the installer copies it here

# The sign-in decides which models exist; this is the one Codex itself uses for this account.
DEFAULT_MODEL = "gpt-6.2-astra"
# Everything that lets Codex act by itself. Robin's tools travel through the contract instead.
DISABLED = ("shell_tool", "unified_exec", "apps", "plugins", "browser_use", "browser_use_external",
            "browser_use_full_cdp_access", "computer_use", "image_generation", "multi_agent", "memories",
            "code_mode_host", "goals", "hooks", "tool_suggest", "view_image", "shell_snapshot", "sleep_tool", "sqlite", "skill_mcp_dependency_install", "in_app_browser")
# Codex tells the model that its folder is read-only. That is true for its own tools, which are off; the model took it
# for Robin's tools and refused to write files. The lock stays, only the sentence about it is left out.
UNSAID = ("include_permissions_instructions", "include_environment_context")
LIMIT = re.compile(r"out of credits|usage limit|rate limit|quota|too many requests|\b429\b", re.I)


logger = logging.getLogger(__name__)
STALL_SECONDS = 60.0


# Robin's server ends the instructions with what it remembers about this request. It changes with every
# request, so it travels with the message: changed instructions would make the model read everything again.
MEMORY = "--- what you already know (local memory) ---"


def split_memory(system: str) -> tuple[str, str]:
    start = system.find(MEMORY)
    return (system, "") if start < 0 else (system[:start].rstrip(), system[start + len(MEMORY):].strip())


def split_memory_keeping_tools(system: str) -> tuple[str, str]:
    """The tool list follows the memory here, and it belongs to the instructions."""
    rules, memory = split_memory(system)
    at = memory.find(base.CONTRACT.strip())
    return (rules, memory) if at < 0 else (rules + "\n\n" + memory[at:], memory[:at].strip())


def with_memory(memory: str) -> str:
    return f"[What Robin remembers that may help with this step. It is background, not a request.\n{memory}]"


class CodexCLIError(base.OpenCodeCLIError):
    pass


def parse_events(out: str, err: str, code: int) -> tuple[str, dict]:
    texts, problem = [], ""
    usage = {"input_tokens": 0, "output_tokens": 0, "cache_read_input_tokens": 0}
    for line in out.splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if not isinstance(event, dict):
            continue
        kind, item = event.get("type"), event.get("item") or {}
        if kind == "item.completed" and item.get("type") == "agent_message":
            texts.append(str(item.get("text") or ""))
        elif kind == "turn.completed":
            used = event.get("usage") or {}
            cached = int(used.get("cached_input_tokens") or 0)
            usage = {"input_tokens": max(0, int(used.get("input_tokens") or 0) - cached),
                     "output_tokens": int(used.get("output_tokens") or 0), "cache_read_input_tokens": cached}
        elif kind in ("error", "turn.failed"):
            detail = event.get("error") if isinstance(event.get("error"), dict) else event
            problem = str(detail.get("message") or problem)
    if texts and not problem and code == 0:
        # Earlier messages are progress notes; a tool request may sit in any of them.
        return "\n".join(texts) if base.OPEN in "".join(texts) else texts[-1], usage
    raise failure(problem or err.strip()[-400:] or f"exit code {code}")


def failure(detail: str) -> CodexCLIError:
    if LIMIT.search(detail):
        wait = re.search(r"try again in (?:(\d+) days?)?\s*(?:(\d+) hours?)?\s*(?:(\d+) min\w*)?", detail, re.I)
        seconds = sum(int(n or 0) * unit for n, unit in zip(wait.groups(), (86400, 3600, 60))) if wait else 0
        return CodexCLIError(f"429 Codex usage limit reached. {detail}", 429, int(time.time() + seconds) if seconds else None)
    if re.search(r"not logged in|sign in|unauthorized|\b401\b", detail, re.I):
        return CodexCLIError(f"Codex is signed out. Run `codex login` in a terminal. {detail}", 401)
    return CodexCLIError(f"Codex failed: {detail}")


def changed_rules(old: str, new: str) -> str:
    """What to tell an open conversation when the instructions or tools changed since it began."""
    before, after = old.splitlines(), new.splitlines()
    gone, fresh = set(before) - set(after), set(after) - set(before)
    added = [line for line in after if line in fresh and line.strip()]
    removed = [line[:160] for line in before if line in gone and line.strip()]
    if not added and not removed:
        return ""
    return "\n".join(["[Robin's instructions changed. These lines apply from now on:", *added,
                      *(["These no longer apply (shown shortened):", *removed] if removed else []), "]"])


class ServerGone(RuntimeError):
    """The running Codex cannot take this step; ``codex exec`` can."""


class _Server:
    """The one running Codex. Its conversations live in memory only, like ``exec --ephemeral``."""
    lock = threading.Lock()
    current: "_Server | None" = None
    THREADS = 12

    @classmethod
    def get(cls, command: str, env: dict, cwd: Path) -> "_Server":
        with cls.lock:
            if cls.current is None or cls.current.proc.poll() is not None:
                cls.current = cls(command, env, cwd)
            return cls.current

    @classmethod
    def clear(cls) -> None:
        with cls.lock:
            old, cls.current = cls.current, None
        if old:
            base.OpenCodeCLIClient._stop(old.proc)

    def __init__(self, command: str, env: dict, cwd: Path):
        argv = [command, "app-server", "-c", 'web_search="disabled"', "-c", "project_doc_max_bytes=0"]
        for name in DISABLED:
            argv += ["--disable", name]
        self.proc = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                     text=True, encoding="utf-8", errors="replace", env=env, cwd=cwd)
        self.cwd, self.number, self.write_lock = str(cwd), 0, threading.Lock()
        self.answers: dict[int, queue.Queue] = {}
        self.events: dict[str, queue.Queue] = {}
        self.known: OrderedDict = OrderedDict()  # what a conversation holds -> (thread, the calls it last asked for)
        threading.Thread(target=self._read, daemon=True).start()
        self.call("initialize", {"clientInfo": {"name": "robin", "version": "1"}})
        self._send({"method": "initialized"})

    def _send(self, message: dict) -> None:
        try:
            with self.write_lock:
                self.proc.stdin.write(json.dumps(message, ensure_ascii=False) + "\n")
                self.proc.stdin.flush()
        except (OSError, ValueError) as error:
            raise ServerGone(str(error)) from None

    def _read(self) -> None:
        for line in self.proc.stdout:
            try:
                event = json.loads(line)
            except ValueError:
                continue
            if "method" in event and "id" in event:
                # Codex asks to act by itself. Only Robin's engine may act.
                try:
                    self._send({"id": event["id"], "error": {"code": -32601, "message": "Not available here."}})
                except ServerGone:
                    pass
            elif "id" in event:
                if waiting := self.answers.pop(event["id"], None):
                    waiting.put(event)
            elif waiting := self.events.get((event.get("params") or {}).get("threadId")):
                waiting.put(event)
        for waiting in (*self.answers.values(), *self.events.values()):
            waiting.put(None)

    def call(self, method: str, params: dict, timeout: float = 20) -> dict:
        waiting: queue.Queue = queue.Queue()
        with self.write_lock:
            self.number += 1
            number = self.number
            self.answers[number] = waiting
        self._send({"id": number, "method": method, "params": params})
        try:
            answer = waiting.get(timeout=timeout)
        except queue.Empty:
            raise ServerGone(f"no answer to {method}") from None
        if answer is None or "error" in answer:
            raise ServerGone(str((answer or {}).get("error") or "it ended")[:300])
        return answer["result"]

    def start(self, model: str, system: str) -> str:
        return self.call("thread/start", {
            "model": model, "cwd": self.cwd, "approvalPolicy": "never", "sandbox": "read-only", "ephemeral": True,
            "baseInstructions": system, "config": {"model_reasoning_effort": "low", **{name: False for name in UNSAID}}})["thread"]["id"]

    def turn(self, thread: str, text: str, deadline: float, closed) -> tuple[str, dict]:
        texts, problem, turn = [], "", None
        usage = {"input_tokens": 0, "output_tokens": 0, "cache_read_input_tokens": 0}
        waiting = self.events[thread] = queue.Queue()
        last = time.monotonic()
        try:
            turn = self.call("turn/start", {"threadId": thread, "input": [{"type": "text", "text": text}]})["turn"]["id"]
            while True:
                try:
                    event = waiting.get(timeout=.2)
                except queue.Empty:
                    now = time.monotonic()
                    if closed() or now > deadline or now - last > STALL_SECONDS:
                        self._send({"id": 0, "method": "turn/interrupt", "params": {"threadId": thread, "turnId": turn}})
                        if closed() or now > deadline:
                            raise TimeoutError("Codex was stopped." if closed() else "Codex did not answer in time.")
                        raise ServerGone("no output")
                    continue
                if event is None:
                    raise ServerGone("it ended")
                last, kind, data = time.monotonic(), event["method"], event.get("params") or {}
                if kind == "item/completed" and (data.get("item") or {}).get("type") == "agentMessage":
                    texts.append(str(data["item"].get("text") or ""))
                elif kind == "thread/tokenUsage/updated":
                    used = (data.get("tokenUsage") or {}).get("last") or {}
                    cached = int(used.get("cachedInputTokens") or 0)
                    usage = {"input_tokens": max(0, int(used.get("inputTokens") or 0) - cached),
                             "output_tokens": int(used.get("outputTokens") or 0), "cache_read_input_tokens": cached}
                elif kind == "error" and not data.get("willRetry"):
                    problem = str((data.get("error") or {}).get("message") or problem)
                elif kind == "turn/completed":
                    done = data.get("turn") or {}
                    problem = str((done.get("error") or {}).get("message") or problem)
                    if done.get("status") != "completed" or not texts:
                        raise failure(problem or "it sent no answer")
                    return ("\n".join(texts) if base.OPEN in "".join(texts) else texts[-1]), usage
        finally:
            self.events.pop(thread, None)


atexit.register(_Server.clear)


def _asked(message: dict) -> list:
    """The calls in an assistant message, in a form that survives the engine's own formatting."""
    found = []
    for call in base._calls(message):
        try:
            found.append([call["name"], json.loads(call["arguments"] or "{}")])
        except ValueError:
            found.append([call["name"], call["arguments"]])
    return found


class CodexCLIClient(base.OpenCodeCLIClient):
    label = "codex-cli"

    def __init__(self, *, api_key=None, base_url=None, command=None, **kwargs):
        super().__init__(api_key=api_key or "codex-cli", base_url=base_url or "acp://codex-cli",
                         command=command or os.environ.get("ROBIN_CODEX_COMMAND") or "codex", **kwargs)

        self._step = threading.local()
        self._closes = 0

    def close(self) -> None:
        self._closes += 1
        super().close()

    def _create(self, *, model=None, messages=None, tools=None, **kwargs):
        self._step.turns = [m for m in messages or [] if isinstance(m, dict) and m.get("role") not in ("system", "developer")]
        self._step.tools = {str((t.get("function") or t).get("name")) for t in tools or [] if isinstance(t, dict)}
        self._step.tries = 0
        return super()._create(model=model or DEFAULT_MODEL, messages=messages, tools=tools, **kwargs)

    def _env(self) -> dict:
        return base.cli_env("CODEX_HOME")

    def _ask(self, model: str, system: str, prompt: str, deadline: float) -> tuple[str, dict]:
        from hermes_constants import get_hermes_home
        home = Path(get_hermes_home()) / "codex-cli"
        (home / "workspace").mkdir(parents=True, exist_ok=True, mode=0o700)
        try:
            return self._warm(model, system, prompt, deadline, home / "workspace")
        except FileNotFoundError:
            raise CodexCLIError("The Codex CLI is not installed or not on PATH.") from None
        except ServerGone as error:
            logger.warning("codex-cli: the running Codex could not answer (%s), starting a separate one", error)
            _Server.clear()
        return self._exec(model, system, prompt, deadline)

    def _warm(self, model, system, prompt, deadline, cwd) -> tuple[str, dict]:
        server, turns, closes = _Server.get(self._command, self._env(), cwd), self._step.turns, self._closes
        self._step.tries += 1
        system, memory = split_memory_keeping_tools(system)

        # Continue the open conversation that already holds the most of this history, and send only the rest.
        marks, mark = [], ""
        for m in turns:
            mark = hashlib.sha256(json.dumps([mark, base._record(m)], ensure_ascii=False, sort_keys=True).encode()).hexdigest()
            marks.append(mark)
        thread, new, heard, told = None, prompt, "", system
        for at in range(len(turns) - 2, 0, -1) if self._step.tries == 1 else ():
            if turns[at].get("role") != "assistant" or (model, marks[at - 1]) not in server.known:
                continue
            found = server.known.pop((model, marks[at - 1]))
            if found[1] != _asked(turns[at]):
                continue
            thread, heard, told, rest = found[0], found[2], found[3], turns[at + 1:]
            new = base._text(rest[0].get("content")) if len(rest) == 1 and rest[0].get("role") == "user" else \
                "What happened since your last message, one JSON record per line: real tool results, new messages, and " \
                "replies already given. Go on from the last record: call a tool, or answer the owner in plain words.\n" + \
                "\n".join(json.dumps(base._record(m), ensure_ascii=False) for m in rest)
            if found[4]:
                new = "[Everything you wrote after your last tool_call block was cut off and never happened.]\n\n" + new
            if told != system:
                new = changed_rules(told, system) + "\n\n" + new
            break
        kept = thread is not None
        if memory and memory != heard:
            new = with_memory(memory) + "\n\n" + new
        thread = thread or server.start(model, system)
        text, usage = server.turn(thread, new or "(empty message)", deadline, lambda: self._closes != closes)
        calls, _, problem = base.parse_reply(text, self._step.tools)
        if not problem and marks:
            cut = bool(calls) and (text.count(base.OPEN) != len(calls) or not text.rstrip().endswith(base.CLOSE))
            asked = [[c.function.name, json.loads(c.function.arguments)] for c in calls]
            server.known[model, marks[-1]] = (thread, asked, memory or heard, system, cut)
            while len(server.known) > server.THREADS:
                server.known.popitem(last=False)
        logger.info("codex-cli: %s conversation, %d characters sent", "open" if kept else "new", len(new))
        return text, usage

    def _exec(self, model: str, system: str, prompt: str, deadline: float) -> tuple[str, dict]:
        from hermes_constants import get_hermes_home
        home = Path(get_hermes_home()) / "codex-cli"
        (home / "workspace").mkdir(parents=True, exist_ok=True, mode=0o700)
        env = self._env()
        with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=home, prefix="system-", suffix=".md", **({"delete_on_close": False} if os.name == "nt" else {})) as rules:
            rules.write(system)
            rules.flush()
            argv = [self._command, "exec", "--json", "--ephemeral", "--ignore-user-config", "--ignore-rules",
                    "--skip-git-repo-check", "--sandbox", "read-only", "--model", model,
                    "-c", f"model_instructions_file={json.dumps(rules.name)}", "-c", 'approval_policy="never"',
                    "-c", 'web_search="disabled"', "-c", 'model_reasoning_effort="low"', "-c", "project_doc_max_bytes=0"]
            for name in UNSAID:
                argv += ["-c", f"{name}=false"]
            for name in DISABLED:
                argv += ["--disable", name]
            try:
                proc = subprocess.Popen([*argv, "-"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                        text=True, encoding="utf-8", errors="replace", env=env, cwd=home / "workspace")
            except FileNotFoundError:
                raise CodexCLIError("The Codex CLI is not installed or not on PATH.") from None
            with self._lock:
                self._live.add(proc)
                self.is_closed = False
            try:
                out, err = proc.communicate(input=prompt, timeout=max(1.0, deadline - time.monotonic()))
            except subprocess.TimeoutExpired:
                self._stop(proc)
                raise TimeoutError("Codex did not answer in time.") from None
            finally:
                with self._lock:
                    self._live.discard(proc)
        return parse_events(out, err, proc.returncode)
