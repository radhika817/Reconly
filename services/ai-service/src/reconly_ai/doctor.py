from __future__ import annotations

import asyncio
import json
import time
from dataclasses import dataclass
from typing import Literal
from urllib.parse import urlparse

import httpx
from pydantic import BaseModel, ConfigDict, ValidationError

from reconly_ai.config import ConfigError, Settings, load_settings
from reconly_ai.providers import (
    OpenAICompatibleProvider,
    ProviderRateLimitError,
    ProviderRequestError,
    UnsupportedToolsError,
)


class _DoctorStructuredSample(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["ok"]
    reason: str
    confidence: Literal["high", "medium", "low"]


@dataclass(frozen=True)
class DoctorCheck:
    name: str
    status: Literal["PASS", "WARN", "FAIL", "SKIP"]
    detail: str
    fix: str = ""
    latency_ms: int | None = None


@dataclass(frozen=True)
class DoctorResult:
    checks: list[DoctorCheck]
    verdict: Literal["Usable for the assistant", "Partly usable", "Not usable"]
    verdict_reason: str
    privacy_note: str
    exit_code: int


_DUMMY_TOOL = [
    {
        "name": "get_time_zone_name",
        "description": "Return the IANA time zone name for a city.",
        "input_schema": {
            "type": "object",
            "properties": {
                "city": {"type": "string", "description": "City name"},
            },
            "required": ["city"],
            "additionalProperties": False,
        },
    }
]


def _safe_scheme_host(raw_url: str | None) -> str:
    if not raw_url:
        return "none"
    parsed = urlparse(raw_url)
    return f"{parsed.scheme}://{parsed.netloc}"


async def run_doctor_async(
    env: dict[str, str] | None = None,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> DoctorResult:
    checks: list[DoctorCheck] = []
    try:
        cfg: Settings = load_settings(env)
    except ConfigError as exc:
        msg = str(exc)
        checks.append(
            DoctorCheck(
                name="config",
                status="FAIL",
                detail=msg,
                fix="Verify AI_PROVIDER, AI_BASE_URL, AI_MODEL, and AI_ALLOW_REMOTE_PROVIDER.",
            )
        )
        return DoctorResult(
            checks=checks,
            verdict="Not usable",
            verdict_reason=msg,
            privacy_note="Privacy: blocked before any model request.",
            exit_code=1,
        )

    checks.append(
        DoctorCheck(
            name="config",
            status="PASS",
            detail=(
                f"provider={cfg.ai_provider}, model={cfg.ai_model or 'default'}, "
                f"base={_safe_scheme_host(cfg.ai_base_url)}, "
                f"schema_compat={cfg.ai_tool_schema_compat}"
            ),
        )
    )

    privacy_note = (
        f"Privacy: {cfg.endpoint_kind} endpoint ({cfg.endpoint_host}) — "
        + (
            "prompts and tool data stay on this machine/network."
            if cfg.endpoint_kind == "local"
            else "prompts, tool data, and answers leave this machine; use synthetic data only."
        )
    )

    if cfg.endpoint_kind == "remote":
        checks.append(
            DoctorCheck(
                name="endpoint_guard",
                status="PASS",
                detail=f"remote ({cfg.endpoint_host}), AI_ALLOW_REMOTE_PROVIDER=true",
            )
        )
    else:
        checks.append(
            DoctorCheck(
                name="endpoint_guard",
                status="PASS",
                detail=f"local ({cfg.endpoint_host})",
            )
        )

    if cfg.ai_provider != "openai_compatible":
        checks.append(
            DoctorCheck(
                name="provider_probe",
                status="SKIP",
                detail=f"HTTP probe applies to openai_compatible (configured: {cfg.ai_provider})",
            )
        )
        return DoctorResult(
            checks=checks,
            verdict="Usable for the assistant",
            verdict_reason=f"{cfg.ai_provider} configuration validated",
            privacy_note=privacy_note,
            exit_code=0,
        )

    assert cfg.ai_base_url is not None
    assert cfg.ai_model is not None

    headers: dict[str, str] = {}
    if cfg.ai_api_key:
        headers["Authorization"] = f"Bearer {cfg.ai_api_key}"

    # 1. Reachability + Auth + Model listing (GET /models)
    available_models: list[str] | None = None
    t0 = time.monotonic()
    try:
        async with httpx.AsyncClient(
            base_url=cfg.ai_base_url,
            follow_redirects=False,
            timeout=httpx.Timeout(min(cfg.ai_turn_timeout_seconds, 15.0)),
            transport=transport,
        ) as client:
            resp = await client.get("/models", headers=headers)
        lat_models = max(0, int((time.monotonic() - t0) * 1000))
    except httpx.TimeoutException:
        checks.append(
            DoctorCheck(
                name="reachability",
                status="FAIL",
                detail="Timed out connecting to /models",
                fix="Verify AI_BASE_URL is running and reachable.",
            )
        )
        return DoctorResult(
            checks=checks,
            verdict="Not usable",
            verdict_reason="Endpoint timed out on /models",
            privacy_note=privacy_note,
            exit_code=1,
        )
    except httpx.HTTPError:
        checks.append(
            DoctorCheck(
                name="reachability",
                status="FAIL",
                detail="Failed to connect to /models",
                fix="Start your model server or check AI_BASE_URL.",
            )
        )
        return DoctorResult(
            checks=checks,
            verdict="Not usable",
            verdict_reason="Endpoint unreachable",
            privacy_note=privacy_note,
            exit_code=1,
        )

    if resp.status_code in (401, 403):
        checks.append(
            DoctorCheck(
                name="reachability",
                status="PASS",
                detail=f"Reachable (HTTP {resp.status_code})",
                latency_ms=lat_models,
            )
        )
        checks.append(
            DoctorCheck(
                name="authentication",
                status="FAIL",
                detail=f"Authentication rejected (HTTP {resp.status_code})",
                fix="Set a valid AI_API_KEY in .env (never commit keys).",
            )
        )
        return DoctorResult(
            checks=checks,
            verdict="Not usable",
            verdict_reason=f"Authentication failed (HTTP {resp.status_code})",
            privacy_note=privacy_note,
            exit_code=1,
        )

    if resp.status_code == 404:
        checks.append(
            DoctorCheck(
                name="reachability",
                status="PASS",
                detail="Reachable but /models is not listable (HTTP 404)",
                latency_ms=lat_models,
            )
        )
        checks.append(DoctorCheck(name="authentication", status="PASS", detail="No auth error"))
        checks.append(
            DoctorCheck(
                name="model_exists",
                status="SKIP",
                detail="/models returned 404; cannot verify model list",
            )
        )
    elif resp.status_code >= 400:
        checks.append(
            DoctorCheck(
                name="reachability",
                status="FAIL",
                detail=f"/models returned HTTP {resp.status_code}",
                fix="Verify AI_BASE_URL points to an OpenAI-compatible /v1 endpoint.",
                latency_ms=lat_models,
            )
        )
        return DoctorResult(
            checks=checks,
            verdict="Not usable",
            verdict_reason=f"/models returned HTTP {resp.status_code}",
            privacy_note=privacy_note,
            exit_code=1,
        )
    else:
        checks.append(
            DoctorCheck(
                name="reachability",
                status="PASS",
                detail="GET /models succeeded",
                latency_ms=lat_models,
            )
        )
        checks.append(DoctorCheck(name="authentication", status="PASS", detail="Accepted"))
        try:
            models_json = resp.json()
            data_list = models_json.get("data") if isinstance(models_json, dict) else None
            if isinstance(data_list, list):
                available_models = [
                    str(m.get("id"))
                    for m in data_list
                    if isinstance(m, dict) and m.get("id")
                ]
        except ValueError:
            available_models = None

        if available_models is not None:
            if cfg.ai_model in available_models:
                checks.append(
                    DoctorCheck(
                        name="model_exists",
                        status="PASS",
                        detail=f"Model '{cfg.ai_model}' is listed",
                    )
                )
            else:
                sample = ", ".join(available_models[:10]) or "(none)"
                checks.append(
                    DoctorCheck(
                        name="model_exists",
                        status="FAIL",
                        detail=f"Model '{cfg.ai_model}' not found in /models. Available: {sample}",
                        fix="Pull the model or update AI_MODEL to one of the listed IDs.",
                    )
                )
        else:
            checks.append(
                DoctorCheck(
                    name="model_exists",
                    status="SKIP",
                    detail="/models response did not include a standard 'data' list",
                )
            )

    provider = OpenAICompatibleProvider(
        base_url=cfg.ai_base_url,
        model=cfg.ai_model,
        api_key=cfg.ai_api_key,
        timeout_seconds=cfg.ai_turn_timeout_seconds,
        min_seconds_between_calls=cfg.ai_min_seconds_between_calls,
        tool_schema_compat=cfg.ai_tool_schema_compat,
        transport=transport,
    )

    # 2. Minimal chat round trip (call 1 of max 3 model calls)
    t1 = time.monotonic()
    try:
        chat_resp = await provider.complete(
            messages=[{"role": "user", "content": "Reply with OK"}],
            tools=[],
            system="Reply concisely with OK.",
            max_tokens=16,
        )
        lat_chat = max(0, int((time.monotonic() - t1) * 1000))
        usage_present = chat_resp.usage.input_tokens > 0 or chat_resp.usage.output_tokens > 0
        checks.append(
            DoctorCheck(
                name="chat_round_trip",
                status="PASS",
                detail=f"Completed (usage_present={usage_present})",
                latency_ms=lat_chat,
            )
        )
        checks.append(
            DoctorCheck(
                name="usage_fields",
                status="PASS" if usage_present else "WARN",
                detail=(
                    f"in={chat_resp.usage.input_tokens}, out={chat_resp.usage.output_tokens}"
                    if usage_present
                    else "Provider omitted or zeroed token usage fields"
                ),
            )
        )
    except ProviderRateLimitError:
        checks.append(
            DoctorCheck(
                name="chat_round_trip",
                status="FAIL",
                detail="Rate limit (429/503) exhausted after retries",
                fix="Wait and retry, or increase AI_MIN_SECONDS_BETWEEN_CALLS.",
            )
        )
        return DoctorResult(
            checks=checks,
            verdict="Not usable",
            verdict_reason="Provider rate limit exhausted",
            privacy_note=privacy_note,
            exit_code=1,
        )
    except ProviderRequestError as exc:
        checks.append(
            DoctorCheck(
                name="chat_round_trip",
                status="FAIL",
                detail=str(exc),
                fix="Check AI_BASE_URL, AI_MODEL, and AI_API_KEY.",
            )
        )
        return DoctorResult(
            checks=checks,
            verdict="Not usable",
            verdict_reason=str(exc),
            privacy_note=privacy_note,
            exit_code=1,
        )

    # 3. Tool calling (call 2 of max 3 model calls)
    tool_ok = False
    t2 = time.monotonic()
    try:
        tool_resp = await provider.complete(
            messages=[
                {
                    "role": "user",
                    "content": "Call get_time_zone_name with city='Kolkata'.",
                }
            ],
            tools=_DUMMY_TOOL,
            system="You must call the get_time_zone_name tool.",
            max_tokens=128,
        )
        lat_tool = max(0, int((time.monotonic() - t2) * 1000))
        if not tool_resp.tool_calls:
            checks.append(
                DoctorCheck(
                    name="tool_calling",
                    status="FAIL",
                    detail="Model replied in prose without emitting a tool call",
                    fix="Choose a model that supports OpenAI-style function/tool calling.",
                    latency_ms=lat_tool,
                )
            )
        else:
            tc = tool_resp.tool_calls[0]
            if "__malformed_arguments__" in tc.arguments or not isinstance(
                tc.arguments.get("city"), str
            ):
                checks.append(
                    DoctorCheck(
                        name="tool_calling",
                        status="FAIL",
                        detail=f"Tool call '{tc.name}' returned invalid/malformed arguments",
                        fix="Choose a model with stronger tool-calling JSON reliability.",
                        latency_ms=lat_tool,
                    )
                )
            else:
                tool_ok = True
                checks.append(
                    DoctorCheck(
                        name="tool_calling",
                        status="PASS",
                        detail=f"Called '{tc.name}' with valid JSON arguments",
                        latency_ms=lat_tool,
                    )
                )
    except UnsupportedToolsError:
        checks.append(
            DoctorCheck(
                name="tool_calling",
                status="FAIL",
                detail="Endpoint reported that this model does not support tool calling",
                fix="Switch AI_MODEL to a tool-capable model.",
            )
        )
    except ProviderRateLimitError:
        checks.append(
            DoctorCheck(
                name="tool_calling",
                status="FAIL",
                detail="Rate limit (429/503) exhausted during tool-calling probe",
                fix="Increase AI_MIN_SECONDS_BETWEEN_CALLS.",
            )
        )
        return DoctorResult(
            checks=checks,
            verdict="Not usable",
            verdict_reason="Provider rate limit exhausted",
            privacy_note=privacy_note,
            exit_code=1,
        )
    except ProviderRequestError as exc:
        checks.append(
            DoctorCheck(
                name="tool_calling",
                status="FAIL",
                detail=str(exc),
                fix="Verify endpoint tool-calling support.",
            )
        )

    # 4. Structured JSON answer (call 3 of max 3 model calls)
    structured_ok = False
    t3 = time.monotonic()
    try:
        json_resp = await provider.complete(
            messages=[
                {
                    "role": "user",
                    "content": (
                        'Return ONLY JSON matching '
                        '{"status":"ok","reason":"...","confidence":"high"}.'
                    ),
                }
            ],
            tools=[],
            system="Respond with valid JSON only, no markdown fences.",
            max_tokens=128,
        )
        lat_json = max(0, int((time.monotonic() - t3) * 1000))
        cleaned = json_resp.text.strip()
        if cleaned.startswith("```"):
            lines = cleaned.splitlines()
            if len(lines) >= 3 and lines[-1].strip() == "```":
                cleaned = "\n".join(lines[1:-1]).strip()
        parsed_obj = json.loads(cleaned)
        _DoctorStructuredSample.model_validate(parsed_obj)
        structured_ok = True
        checks.append(
            DoctorCheck(
                name="structured_answer",
                status="PASS",
                detail="Valid 3-field JSON parsed strictly",
                latency_ms=lat_json,
            )
        )
    except (json.JSONDecodeError, ValidationError):
        checks.append(
            DoctorCheck(
                name="structured_answer",
                status="FAIL",
                detail="Model response did not match the 3-field JSON schema",
                fix="Choose a model with reliable JSON output.",
            )
        )
    except ProviderRateLimitError:
        checks.append(
            DoctorCheck(
                name="structured_answer",
                status="FAIL",
                detail="Rate limit (429/503) exhausted during JSON probe",
                fix="Increase AI_MIN_SECONDS_BETWEEN_CALLS.",
            )
        )
        return DoctorResult(
            checks=checks,
            verdict="Not usable",
            verdict_reason="Provider rate limit exhausted",
            privacy_note=privacy_note,
            exit_code=1,
        )
    except ProviderRequestError as exc:
        checks.append(
            DoctorCheck(
                name="structured_answer",
                status="FAIL",
                detail=str(exc),
                fix="Check endpoint stability and timeout.",
            )
        )

    model_missing = any(c.name == "model_exists" and c.status == "FAIL" for c in checks)
    if tool_ok and structured_ok and not model_missing:
        return DoctorResult(
            checks=checks,
            verdict="Usable for the assistant",
            verdict_reason="All checks passed",
            privacy_note=privacy_note,
            exit_code=0,
        )

    reasons: list[str] = []
    if model_missing:
        reasons.append("model not listed in /models")
    if not tool_ok:
        reasons.append("tool calling failed")
    if not structured_ok:
        reasons.append("structured JSON check failed")
    return DoctorResult(
        checks=checks,
        verdict="Partly usable",
        verdict_reason=", ".join(reasons),
        privacy_note=privacy_note,
        exit_code=0,
    )


def format_doctor_report(result: DoctorResult) -> str:
    lines: list[str] = [
        "Reconly AI Doctor",
        "=================",
        f"{'Check':<18} {'Status':<6} {'Latency':<9} Details",
        "-" * 72,
    ]
    for c in result.checks:
        lat = f"{c.latency_ms}ms" if c.latency_ms is not None else "-"
        lines.append(f"{c.name:<18} {c.status:<6} {lat:<9} {c.detail}")
        if c.fix:
            lines.append(f"{'':<18} {'':<6} {'':<9} Fix: {c.fix}")
    lines.append("-" * 72)
    lines.append(f"Verdict: {result.verdict} ({result.verdict_reason})")
    lines.append(result.privacy_note)
    return "\n".join(lines)


def main() -> int:
    result = asyncio.run(run_doctor_async())
    print(format_doctor_report(result))
    return result.exit_code


if __name__ == "__main__":
    raise SystemExit(main())
