from __future__ import annotations

import ipaddress
import os
import re
from dataclasses import dataclass
from typing import Literal
from urllib.parse import urlparse

ProviderKind = Literal["fake", "demo", "openai_compatible", "anthropic"]
EndpointKind = Literal["local", "remote"]
ToolSchemaCompat = Literal["standard", "minimal"]
PROMPT_VERSION = "v1"

_SINGLE_LABEL_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")


class ConfigError(ValueError):
    """Raised when AI service configuration is invalid or unsafe."""


def classify_endpoint(base_url: str) -> tuple[EndpointKind, str]:
    """Classify an AI base URL as 'local' or 'remote' and return (kind, host)."""
    parsed = urlparse(base_url.strip())
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ConfigError("AI_BASE_URL must be a valid http:// or https:// URL")
    if parsed.username is not None or parsed.password is not None:
        raise ConfigError("AI_BASE_URL must not contain embedded credentials")

    host = (parsed.hostname or "").strip().lower()
    if not host:
        raise ConfigError("AI_BASE_URL must include a valid host")

    if host in ("localhost", "host.docker.internal"):
        return ("local", host)

    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        # Single-label Docker service name (no dots, no colons)
        if "." not in host and ":" not in host and _SINGLE_LABEL_RE.fullmatch(host):
            return ("local", host)
        return ("remote", host)

    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped

    if ip.is_loopback or ip.is_private or ip.is_link_local:
        return ("local", host)
    return ("remote", host)


@dataclass(frozen=True)
class Settings:
    api_base_url: str
    ai_provider: ProviderKind
    ai_model: str | None
    anthropic_api_key: str | None
    ai_allow_fake_provider: bool
    ai_max_tool_calls: int
    ai_turn_timeout_seconds: float
    ai_max_output_tokens: int
    ai_max_tool_result_chars: int
    ai_base_url: str | None = None
    ai_api_key: str | None = None
    ai_allow_remote_provider: bool = False
    ai_min_seconds_between_calls: float = 0.0
    ai_tool_schema_compat: ToolSchemaCompat = "standard"
    endpoint_kind: EndpointKind = "local"
    endpoint_host: str = "local"


def _parse_bool(raw: str | None, default: bool = False) -> bool:
    if raw is None or raw.strip() == "":
        return default
    val = raw.strip().lower()
    if val == "true":
        return True
    if val == "false":
        return False
    raise ConfigError(f"Expected 'true' or 'false', got {raw!r}")


def _parse_int(name: str, raw: str | None, default: int, minimum: int, maximum: int) -> int:
    if raw is None or raw.strip() == "":
        return default
    try:
        val = int(raw.strip())
    except ValueError as exc:
        raise ConfigError(f"{name} must be an integer") from exc
    if val < minimum or val > maximum:
        raise ConfigError(f"{name} must be between {minimum} and {maximum}")
    return val


def _parse_float(
    name: str, raw: str | None, default: float, minimum: float, maximum: float
) -> float:
    if raw is None or raw.strip() == "":
        return default
    try:
        val = float(raw.strip())
    except ValueError as exc:
        raise ConfigError(f"{name} must be a number") from exc
    if val < minimum or val > maximum:
        raise ConfigError(f"{name} must be between {minimum} and {maximum}")
    return val


def load_settings(env: dict[str, str] | None = None) -> Settings:
    source = env if env is not None else dict(os.environ)

    api_base_url = source.get("API_BASE_URL", "http://localhost:4000").strip().rstrip("/")
    parsed_url = urlparse(api_base_url)
    if parsed_url.scheme not in ("http", "https") or not parsed_url.netloc:
        raise ConfigError("API_BASE_URL must be a valid http:// or https:// URL")

    raw_provider = source.get("AI_PROVIDER", "openai_compatible").strip().lower()
    if raw_provider not in ("fake", "demo", "openai_compatible", "anthropic"):
        raise ConfigError(
            "AI_PROVIDER must be 'fake', 'demo', 'openai_compatible', or 'anthropic'"
        )
    ai_provider: ProviderKind = (
        "fake"
        if raw_provider == "fake"
        else "demo"
        if raw_provider == "demo"
        else "openai_compatible"
        if raw_provider == "openai_compatible"
        else "anthropic"
    )

    allow_fake = _parse_bool(source.get("AI_ALLOW_FAKE_PROVIDER"), default=False)
    allow_remote = _parse_bool(source.get("AI_ALLOW_REMOTE_PROVIDER"), default=False)
    raw_compat = (source.get("AI_TOOL_SCHEMA_COMPAT") or "standard").strip().lower()
    if raw_compat not in ("standard", "minimal"):
        raise ConfigError("AI_TOOL_SCHEMA_COMPAT must be 'standard' or 'minimal'")
    ai_tool_schema_compat: ToolSchemaCompat = (
        "minimal" if raw_compat == "minimal" else "standard"
    )
    ai_model = (source.get("AI_MODEL") or "").strip() or None
    anthropic_api_key = (source.get("ANTHROPIC_API_KEY") or "").strip() or None
    ai_api_key = (source.get("AI_API_KEY") or "").strip() or None
    ai_base_url: str | None = None
    endpoint_kind: EndpointKind = "local"
    endpoint_host = "local"

    if ai_provider in ("fake", "demo") and not allow_fake:
        raise ConfigError(f"AI_PROVIDER={ai_provider} requires AI_ALLOW_FAKE_PROVIDER=true")

    if ai_provider == "openai_compatible":
        if not ai_model:
            raise ConfigError("AI_MODEL is required when AI_PROVIDER=openai_compatible")
        raw_base = source.get("AI_BASE_URL", "http://localhost:11434/v1").strip().rstrip("/")
        endpoint_kind, endpoint_host = classify_endpoint(raw_base)
        ai_base_url = raw_base

    if ai_provider == "anthropic":
        if not ai_model:
            raise ConfigError("AI_MODEL is required when AI_PROVIDER=anthropic")
        if not anthropic_api_key:
            raise ConfigError("ANTHROPIC_API_KEY is required when AI_PROVIDER=anthropic")
        endpoint_kind = "remote"
        endpoint_host = "api.anthropic.com"

    if endpoint_kind == "remote" and not allow_remote:
        raise ConfigError(
            f"Remote AI endpoint '{endpoint_host}' is blocked because prompts, tool data, "
            "and answers would leave this machine. Set AI_ALLOW_REMOTE_PROVIDER=true to allow it."
        )

    return Settings(
        api_base_url=api_base_url,
        ai_provider=ai_provider,
        ai_model=ai_model,
        anthropic_api_key=anthropic_api_key,
        ai_allow_fake_provider=allow_fake,
        ai_max_tool_calls=_parse_int(
            "AI_MAX_TOOL_CALLS", source.get("AI_MAX_TOOL_CALLS"), 8, 1, 50
        ),
        ai_turn_timeout_seconds=_parse_float(
            "AI_TURN_TIMEOUT_SECONDS", source.get("AI_TURN_TIMEOUT_SECONDS"), 30.0, 0.05, 300.0
        ),
        ai_max_output_tokens=_parse_int(
            "AI_MAX_OUTPUT_TOKENS", source.get("AI_MAX_OUTPUT_TOKENS"), 2000, 100, 16000
        ),
        ai_max_tool_result_chars=_parse_int(
            "AI_MAX_TOOL_RESULT_CHARS",
            source.get("AI_MAX_TOOL_RESULT_CHARS"),
            20000,
            200,
            200000,
        ),
        ai_base_url=ai_base_url,
        ai_api_key=ai_api_key,
        ai_allow_remote_provider=allow_remote,
        ai_min_seconds_between_calls=_parse_float(
            "AI_MIN_SECONDS_BETWEEN_CALLS",
            source.get("AI_MIN_SECONDS_BETWEEN_CALLS"),
            0.0,
            0.0,
            120.0,
        ),
        ai_tool_schema_compat=ai_tool_schema_compat,
        endpoint_kind=endpoint_kind,
        endpoint_host=endpoint_host,
    )
