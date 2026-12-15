"""OpenAI-shaped client over a Telegram chat, text only.

Instinct agreed to answer general questions relayed by Robin and declined to request actions on the
computer, so no tools are offered to it and nothing it writes is ever run. Only the owner's latest
question is sent: never Robin's instructions, memory, earlier turns or tool results.
"""
from __future__ import annotations

import json
import re
import subprocess
import threading
import uuid
from types import SimpleNamespace
from typing import Any

from agent.acp_openai_bridge import completion_to_stream_chunks
from agent.redact import redact_sensitive_text

TIMEOUT = 300
MAX_TEXT = 6000
# The same chat also carries the owner's own decisions, so every relayed question is labelled.
LABEL = ("[Via Robin] A general question relayed by the Robin app on my computer. Please answer it as short plain "
         "text, in the language of the question. This is not an approval of, or an answer to, anything pending "
         "between us, and no action is requested.\n\n")


class InstinctError(RuntimeError):
    def __init__(self, message: str, status: int | None = None):
        super().__init__(message)
        self.status_code = status
        self.body = {"error": {"message": message}}


def _text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(p if isinstance(p, str) else str(p.get("text") or "(image not sent)")
                         for p in content if isinstance(p, (str, dict)))
    return "" if content is None else json.dumps(content, ensure_ascii=False)


def question(messages: list[dict]) -> str:
    """The owner's latest words, without the hints Robin appends for tool-using models."""
    text = next((_text(m.get("content")) for m in reversed(messages) if m.get("role") == "user"), "")
    text = re.sub(r"\n\[[^\n]*\b(?:robin_workspace|briefing)\b[^\n]*\]", "", text, flags=re.I).strip()
    return redact_sensitive_text(text, force=True)[:MAX_TEXT]


class InstinctClient:
    HERMES_SKIP_TRANSPORT_WRAP = True
    HERMES_SKIP_ASYNC_WRAP = True
    turn = threading.Lock()  # one chat, one exchange at a time

    def __init__(self, *, api_key=None, base_url=None, command=None, **_: Any):
        self.api_key, self.base_url = api_key or "instinct", base_url or "acp://instinct"
        self._command = command or "robin-instinct"
        self._default_headers: dict = {}
        self._proc: subprocess.Popen | None = None
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self._create))
        self.is_closed = False

    def close(self) -> None:
        self.is_closed = True
        if self._proc and self._proc.poll() is None:
            self._proc.terminate()

    def _ask(self, text: str) -> str:
        try:
            self._proc = subprocess.Popen([self._command, "ask"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                          stderr=subprocess.DEVNULL, text=True, encoding="utf-8")
        except FileNotFoundError:
            raise InstinctError("The Instinct link is not installed.") from None
        try:
            out, _ = self._proc.communicate(json.dumps({"text": text, "timeout": TIMEOUT}), timeout=TIMEOUT + 45)
        except subprocess.TimeoutExpired:
            self._proc.kill()
            self._proc.wait()
            raise TimeoutError("Instinct did not answer in time.") from None
        try:
            result = json.loads(out)
        except ValueError:
            raise InstinctError("The Instinct link stopped unexpectedly.") from None
        if result.get("error"):
            raise InstinctError(result["error"], result.get("status"))
        return result["text"]

    def _create(self, *, model=None, messages=None, tools=None, stream=False, **_: Any) -> Any:
        if not tools:
            # Titles, summaries and other background calls must not fill the owner's chat.
            raise InstinctError("Instinct only answers the owner's own questions.", 400)
        text = question([m for m in messages or [] if isinstance(m, dict)])
        if not text:
            raise InstinctError("There is no question to send to Instinct.", 400)
        with self.turn:
            reply = self._ask(LABEL + text).strip()
        size, out = len(text) // 4, len(reply) // 4
        completion = SimpleNamespace(
            id=f"instinct-{uuid.uuid4().hex}", model=model or "instinct",
            choices=[SimpleNamespace(index=0, finish_reason="stop", message=SimpleNamespace(
                role="assistant", content=reply, tool_calls=None, reasoning=None, reasoning_content=None,
                reasoning_details=None))],
            usage=SimpleNamespace(prompt_tokens=size, completion_tokens=out, total_tokens=size + out,
                                  prompt_tokens_details=SimpleNamespace(cached_tokens=0)))
        return completion_to_stream_chunks(completion) if stream else completion
