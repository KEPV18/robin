"""OpenCode for Robin, served by the installed, unmodified OpenCode CLI.

The CLI owns sign-in and the free-model quota; this plugin never reads OpenCode's credentials.
Named ``opencode-cli`` because the engine aliases ``opencode`` to its direct ``opencode-zen``
API provider, which is a different route.
"""
from typing import Any

from providers import register_provider
from providers.base import ProviderProfile

from .client import OpenCodeCLIClient


class OpenCodeCLIProfile(ProviderProfile):
    def create_client(self, **kwargs: Any) -> Any:
        return OpenCodeCLIClient(**kwargs)

    def fetch_models(self, **_: Any) -> list[str]:
        return list(self.fallback_models)

    def get_model_context_length(self, model: str) -> int:
        return 128_000


register_provider(OpenCodeCLIProfile(
    name="opencode-cli", display_name="OpenCode · free model",
    api_mode="chat_completions", env_vars=(), base_url="acp://opencode-cli",
    auth_type="external_process", process_command="opencode",
    process_command_env_vars=("ROBIN_OPENCODE_COMMAND",),
    fallback_models=(
        "opencode/deepseek-v4.1-flash-free",
        "opencode/flint-v1.1-free",
        "opencode/hy4-flash-free",
        "opencode/iceman-free",
        "opencode/mimo-v2.6-flash-free",
        "opencode/muse-ember-1.1-free",
        "opencode/nemotron-3.5-lightning-free",
        "opencode/nemotron-3.5-super-vl-free",
        "opencode/subq-savant-1.4-free",
        "opencode/tidepool-alpha-free",
    ),
    model_aliases={"deepseek": "opencode/deepseek-v4.1-flash-free", "flash": "opencode/deepseek-v4.1-flash-free"},
    supports_vision=False, default_aux_model="opencode/deepseek-v4.1-flash-free",
))
