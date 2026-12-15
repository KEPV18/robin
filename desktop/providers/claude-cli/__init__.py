"""Claude for Robin, served by the installed, unmodified Claude Code CLI.

The CLI owns sign-in; this plugin never reads its credentials. Named ``claude-cli`` because the
engine aliases ``claude-code`` to its direct Anthropic provider, which is a different route.
"""
from typing import Any

from providers import register_provider
from providers.base import ProviderProfile

from .client import ClaudeCLIClient


class ClaudeCLIProfile(ProviderProfile):
    def create_client(self, **kwargs: Any) -> Any:
        return ClaudeCLIClient(**kwargs)

    def fetch_models(self, **_: Any) -> list[str]:
        return list(self.fallback_models)

    def get_model_context_length(self, model: str) -> int:
        # Deliberately below the model's window: a long transcript drains the shared plan quota.
        return 200_000

    def build_api_kwargs_extras(self, *, reasoning_config: dict | None = None, **_: Any):
        config = reasoning_config or {}
        effort = "low" if config.get("enabled") is False else config.get("effort")
        return {}, ({"reasoning_effort": effort} if effort else {})


register_provider(ClaudeCLIProfile(
    name="claude-cli", display_name="Claude Code · your Claude login",
    api_mode="chat_completions", env_vars=(), base_url="acp://claude-cli",
    auth_type="external_process", process_command="claude",
    process_command_env_vars=("ROBIN_CLAUDE_COMMAND",),
    fallback_models=("claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"),
    model_aliases={"haiku": "claude-haiku-5-5", "sonnet": "claude-sonnet-5-5", "opus": "claude-opus-5-5"},
    supports_vision=True, default_aux_model="claude-haiku-5-5",
))
