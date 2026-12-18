"""Codex for Robin, served by the installed, unmodified Codex CLI.

The CLI owns its ChatGPT sign-in; this plugin never reads its credentials. Named ``codex-cli``
because the engine's ``openai-codex`` is a direct route with a separate sign-in.
"""
from typing import Any

from providers import register_provider
from providers.base import ProviderProfile

from .client import CodexCLIClient, DEFAULT_MODEL


class CodexCLIProfile(ProviderProfile):
    def create_client(self, **kwargs: Any) -> Any:
        return CodexCLIClient(**kwargs)

    def fetch_models(self, **_: Any) -> list[str]:
        return list(self.fallback_models)

    def get_model_context_length(self, model: str) -> int:
        return 200_000


register_provider(CodexCLIProfile(
    name="codex-cli", display_name="Codex · your ChatGPT login",
    api_mode="chat_completions", env_vars=(), base_url="acp://codex-cli",
    auth_type="external_process", process_command="codex",
    process_command_env_vars=("ROBIN_CODEX_COMMAND",),
    fallback_models=(DEFAULT_MODEL,), model_aliases={"codex": DEFAULT_MODEL},
    supports_vision=False, default_aux_model=DEFAULT_MODEL,
))
