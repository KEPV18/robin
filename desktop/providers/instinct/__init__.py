"""Instinct for general text questions. It is never offered tools; the ``robin_workspace`` guard
still asks the owner before any action taken while it is the chosen model."""
from typing import Any

from providers import register_provider
from providers.base import ProviderProfile

from .client import InstinctClient


class InstinctProfile(ProviderProfile):
    def create_client(self, **kwargs: Any) -> Any:
        return InstinctClient(**kwargs)

    def fetch_models(self, **_: Any) -> list[str]:
        return list(self.fallback_models)

    def get_model_context_length(self, model: str) -> int:
        return 100_000


register_provider(InstinctProfile(
    name="instinct", display_name="Instinct · your Telegram account",
    api_mode="chat_completions", env_vars=(), base_url="acp://instinct",
    auth_type="external_process", process_command="robin-instinct",
    fallback_models=("instinct",), supports_vision=False, default_aux_model="instinct",
))
