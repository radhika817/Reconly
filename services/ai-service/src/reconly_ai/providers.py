from __future__ import annotations

import asyncio
import hashlib
import json
import random
import re
import time
from abc import ABC, abstractmethod
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from typing import Any
from urllib.parse import urlparse

import httpx
from anthropic import AsyncAnthropic


class UnsupportedToolsError(RuntimeError):
    """Raised when the configured model/endpoint does not support tool calling."""


class ProviderRequestError(RuntimeError):
    """Raised on sanitized HTTP/network failures talking to a model endpoint."""


class ProviderRateLimitError(ProviderRequestError):
    """Raised when provider 429/503 retries are exhausted."""

    def __init__(self, message: str, *, retries: int = 0) -> None:
        super().__init__(message)
        self.retries = retries


@dataclass(frozen=True)
class LlmToolCall:
    id: str
    name: str
    arguments: dict[str, Any]


@dataclass(frozen=True)
class LlmUsage:
    input_tokens: int
    output_tokens: int


@dataclass(frozen=True)
class LlmResponse:
    text: str
    tool_calls: list[LlmToolCall] = field(default_factory=list)
    usage: LlmUsage = field(default_factory=lambda: LlmUsage(0, 0))
    provider_retries: int = 0


class LlmProvider(ABC):
    @property
    @abstractmethod
    def model_name(self) -> str:
        """Model identifier reported in responses and logs."""

    @abstractmethod
    async def complete(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        system: str,
        max_tokens: int,
    ) -> LlmResponse:
        """Run one model completion turn."""


class AnthropicProvider(LlmProvider):
    def __init__(self, model: str, api_key: str) -> None:
        self._model = model
        self._client = AsyncAnthropic(api_key=api_key)

    @property
    def model_name(self) -> str:
        return self._model

    async def complete(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        system: str,
        max_tokens: int,
    ) -> LlmResponse:
        resp = await self._client.messages.create(
            model=self._model,
            max_tokens=max_tokens,
            system=system,
            tools=tools,  # type: ignore[arg-type]
            messages=messages,  # type: ignore[arg-type]
        )

        text_parts: list[str] = []
        tool_calls: list[LlmToolCall] = []
        for block in resp.content:
            if block.type == "text":
                text_parts.append(block.text)
            elif block.type == "tool_use":
                raw_input = block.input if isinstance(block.input, dict) else {}
                tool_calls.append(
                    LlmToolCall(id=block.id, name=block.name, arguments=dict(raw_input))
                )

        return LlmResponse(
            text="\n".join(text_parts).strip(),
            tool_calls=tool_calls,
            usage=LlmUsage(
                input_tokens=int(getattr(resp.usage, "input_tokens", 0)),
                output_tokens=int(getattr(resp.usage, "output_tokens", 0)),
            ),
        )


class FakeProvider(LlmProvider):
    """Scripted provider for deterministic tests without live model calls."""

    def __init__(
        self,
        responses: list[LlmResponse] | None = None,
        responder: Any | None = None,
        model: str = "fake-reconly-v1",
    ) -> None:
        self._responses = list(responses or [])
        self._responder = responder
        self._model = model
        self.received_calls: list[dict[str, Any]] = []

    @property
    def model_name(self) -> str:
        return self._model

    async def complete(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        system: str,
        max_tokens: int,
    ) -> LlmResponse:
        self.received_calls.append(
            {
                "messages": list(messages),
                "tools": list(tools),
                "system": system,
                "max_tokens": max_tokens,
            }
        )
        if self._responder is not None:
            result = self._responder(messages, tools, system, max_tokens)
            if hasattr(result, "__await__"):
                res: LlmResponse = await result
                return res
            return result  # type: ignore[no-any-return]
        if not self._responses:
            return LlmResponse(text="", tool_calls=[], usage=LlmUsage(10, 5))
        return self._responses.pop(0)


_DEMO_CAUSES_BY_OUTCOME: dict[str, tuple[str, str]] = {
    "MISSING_IN_BANK": (
        "Bank settlement has not arrived or cleared within the configured delay window.",
        "high",
    ),
    "MISSING_IN_GATEWAY": (
        "Bank entry has no corresponding gateway payment or settlement record.",
        "high",
    ),
    "FEE_OR_TAX_DIFFERENCE": (
        "Bank settled net of gateway fee and/or tax components.",
        "high",
    ),
    "AMOUNT_MISMATCH": (
        "Observed bank amount differs from expected gateway amount beyond fee/tax tolerance.",
        "high",
    ),
    "AMBIGUOUS": (
        "Multiple candidate records matched the same key or amount/date window.",
        "medium",
    ),
    "REQUIRES_REVIEW": (
        "Candidate pair scored above threshold with minor amount, date, or reference variance.",
        "medium",
    ),
    "PENDING_OR_DELAYED": (
        "Gateway record is within the expected settlement delay window.",
        "medium",
    ),
    "DUPLICATE": (
        "Multiple records share the same source, currency, direction, reference, and amount.",
        "high",
    ),
}


def _extract_tool_json(content: str) -> dict[str, Any]:
    lines = [ln for ln in content.splitlines() if not ln.startswith("<")]
    return json.loads("\n".join(lines))  # type: ignore[no-any-return]


class DemoProvider(LlmProvider):
    """Deterministic templated provider for local UI work without a model key."""

    @property
    def model_name(self) -> str:
        return "demo-scripted"

    async def complete(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        system: str,
        max_tokens: int,
    ) -> LlmResponse:
        # Turn 1: extract target exception_id from initial user message and call 2 tools
        if len(messages) == 1:
            user_text = str(messages[0].get("content", ""))
            m = re.search(r"Target exception_id:\s*([0-9a-fA-F-]{36})", user_text)
            exc_id = m.group(1) if m else ""
            return LlmResponse(
                text="",
                tool_calls=[
                    LlmToolCall("demo_c1", "get_exception_details", {"exception_id": exc_id}),
                    LlmToolCall("demo_c2", "get_related_transactions", {"exception_id": exc_id}),
                ],
                usage=LlmUsage(80, 30),
            )

        # Turn 2: build templated answer citing real fields from tool results
        det_env: dict[str, Any] = {}
        tx_env: dict[str, Any] = {}
        for msg in messages:
            if msg.get("role") == "user" and isinstance(msg.get("content"), list):
                for block in msg["content"]:
                    if isinstance(block, dict) and block.get("type") == "tool_result":
                        parsed = _extract_tool_json(str(block.get("content", "{}")))
                        if parsed.get("tool") == "get_exception_details":
                            det_env = parsed
                        elif parsed.get("tool") == "get_related_transactions":
                            tx_env = parsed

        det_id = str(det_env.get("toolCallId", ""))
        tx_id = str(tx_env.get("toolCallId", ""))
        det_data = det_env.get("data", {})
        tx_list = tx_env.get("data", {}).get("transactions", [])

        outcome = str(det_data.get("outcome", "MISSING_IN_BANK"))
        currency = str(det_data.get("currency", "INR"))
        amounts = det_data.get("amounts", {})
        expected_minor = str(amounts.get("expectedMinor") or "0")
        observed_minor = str(amounts.get("observedMinor") or "0")
        diff_minor = str(amounts.get("diffMinor") or "0")

        findings: list[dict[str, Any]] = [
            {
                "claim": (
                    f"Exception outcome is {outcome} ({currency}) with expected={expected_minor}, "
                    f"observed={observed_minor}, diff={diff_minor} minor units."
                ),
                "evidence": [
                    {"tool_call_id": det_id, "field": "data.outcome"},
                    {"tool_call_id": det_id, "field": "data.amounts.diffMinor"},
                ],
            }
        ]

        if tx_list:
            first_tx = tx_list[0]
            tx_ev: list[dict[str, str]] = [
                {"tool_call_id": tx_id, "field": "data.transactions[0].amountMinor"},
            ]
            ref_part = ""
            if first_tx.get("reference"):
                ref_part = f" reference {first_tx['reference']}"
                tx_ev.append({"tool_call_id": tx_id, "field": "data.transactions[0].reference"})
            findings.append(
                {
                    "claim": (
                        f"Primary record is {first_tx.get('sourceKind', 'gateway')} "
                        f"{first_tx.get('kind', 'payment')} for {first_tx.get('amountMinor')} "
                        f"minor units{ref_part}."
                    ),
                    "evidence": tx_ev,
                }
            )

        cause_text, likelihood = _DEMO_CAUSES_BY_OUTCOME.get(
            outcome,
            ("Discrepancy requires analyst verification against source statements.", "medium"),
        )

        answer = {
            "summary": f"Demo scripted summary: {outcome} with diff {diff_minor} ({currency}).",
            "findings": findings,
            "possible_causes": [
                {
                    "cause": cause_text,
                    "likelihood": likelihood,
                    "supporting_findings": [0],
                }
            ],
            "next_steps": [
                "Verify the cited transaction reference and settlement timing in the source report."
            ],
            "draft_note": (
                f"Reviewed {outcome} ({currency}, diff {diff_minor} minor units). {cause_text}"
            ),
            "limitations": [
                "Generated by demo-scripted provider without a live language model."
            ],
        }
        return LlmResponse(text=json.dumps(answer), usage=LlmUsage(140, 110))


def _to_openai_messages(
    system: str,
    messages: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = [{"role": "system", "content": system}]
    for msg in messages:
        role = msg.get("role")
        content = msg.get("content")
        if role == "assistant" and isinstance(content, list):
            tool_calls_out: list[dict[str, Any]] = []
            text_parts: list[str] = []
            for block in content:
                if not isinstance(block, dict):
                    continue
                if block.get("type") == "tool_use":
                    tool_calls_out.append(
                        {
                            "id": str(block.get("id", "")),
                            "type": "function",
                            "function": {
                                "name": str(block.get("name", "")),
                                "arguments": json.dumps(block.get("input", {})),
                            },
                        }
                    )
                elif block.get("type") == "text":
                    text_parts.append(str(block.get("text", "")))
            assistant_msg: dict[str, Any] = {
                "role": "assistant",
                "content": "\n".join(text_parts) if text_parts else None,
            }
            if tool_calls_out:
                assistant_msg["tool_calls"] = tool_calls_out
            out.append(assistant_msg)
        elif role == "user" and isinstance(content, list):
            for block in content:
                if isinstance(block, dict) and block.get("type") == "tool_result":
                    out.append(
                        {
                            "role": "tool",
                            "tool_call_id": str(block.get("tool_use_id", "")),
                            "content": str(block.get("content", "")),
                        }
                    )
        else:
            out.append({"role": str(role), "content": str(content or "")})
    return out


_MINIMAL_STRIPPED_SCHEMA_KEYS = frozenset(
    {"additionalProperties", "$schema", "title", "default", "examples"}
)


def strip_schema_keywords(node: Any) -> Any:
    """Recursively remove JSON Schema keywords rejected by some hosted providers."""
    if isinstance(node, dict):
        return {
            k: strip_schema_keywords(v)
            for k, v in node.items()
            if k not in _MINIMAL_STRIPPED_SCHEMA_KEYS
        }
    if isinstance(node, list):
        return [strip_schema_keywords(item) for item in node]
    return node


def _extract_safe_error_message(resp: httpx.Response) -> str:
    try:
        body = resp.json()
    except ValueError:
        return ""
    item: Any = body[0] if isinstance(body, list) and body else body
    if not isinstance(item, dict):
        return ""
    err_obj = item.get("error")
    raw_msg = ""
    if isinstance(err_obj, dict) and err_obj.get("message"):
        raw_msg = str(err_obj.get("message"))
    elif item.get("message"):
        raw_msg = str(item.get("message"))
    elif item.get("detail"):
        raw_msg = str(item.get("detail"))
    cleaned = re.sub(r"[\x00-\x1f\x7f]+", " ", raw_msg).strip()
    return cleaned[:160]


def _synth_tool_call_id(index: int, name: str, args: dict[str, Any]) -> str:
    canonical = f"{name}\x1f{json.dumps(args, sort_keys=True, separators=(',', ':'))}"
    digest = hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:8]
    return f"call_{index}_{digest}"


def parse_retry_after(header_value: str | None, *, cap_seconds: float = 20.0) -> float | None:
    if not header_value:
        return None
    raw = header_value.strip()
    if not raw:
        return None
    try:
        secs = float(raw)
        return max(0.0, min(secs, cap_seconds))
    except ValueError:
        pass
    try:
        dt = parsedate_to_datetime(raw)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=UTC)
        delta = (dt - datetime.now(UTC)).total_seconds()
        return max(0.0, min(delta, cap_seconds))
    except (TypeError, ValueError):
        return None


class OpenAICompatibleProvider(LlmProvider):
    """OpenAI-compatible /chat/completions provider over httpx (e.g. Ollama)."""

    requires_tool_support = True

    def __init__(
        self,
        *,
        base_url: str,
        model: str,
        api_key: str | None = None,
        timeout_seconds: float = 120.0,
        min_seconds_between_calls: float = 0.0,
        tool_schema_compat: str = "standard",
        max_retries: int = 2,
        sleep_fn: Callable[[float], Awaitable[None]] | None = None,
        jitter_fn: Callable[[], float] | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        cleaned = base_url.strip().rstrip("/")
        parsed = urlparse(cleaned)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            raise ValueError("AI_BASE_URL must be a valid http:// or https:// URL")
        if parsed.username is not None or parsed.password is not None:
            raise ValueError("AI_BASE_URL must not contain credentials")
        self._base_url = cleaned
        self._model = model
        self._api_key = api_key
        self._timeout_seconds = timeout_seconds
        self._min_seconds_between_calls = max(0.0, min_seconds_between_calls)
        self._tool_schema_compat = "minimal" if tool_schema_compat == "minimal" else "standard"
        self._max_retries = max(0, max_retries)
        self._sleep_fn = sleep_fn or asyncio.sleep
        self._jitter_fn = jitter_fn or random.Random(42).random  # noqa: S311
        self._transport = transport
        self._pace_lock = asyncio.Lock()
        self._last_call_monotonic: float | None = None

    @property
    def model_name(self) -> str:
        return self._model

    async def complete(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        system: str,
        max_tokens: int,
    ) -> LlmResponse:
        headers: dict[str, str] = {"Content-Type": "application/json"}
        if self._api_key:
            headers["Authorization"] = f"Bearer {self._api_key}"

        payload: dict[str, Any] = {
            "model": self._model,
            "messages": _to_openai_messages(system, messages),
            "max_tokens": max_tokens,
        }
        if tools:
            payload["tools"] = [
                {
                    "type": "function",
                    "function": {
                        "name": t["name"],
                        "description": t.get("description", ""),
                        "parameters": (
                            strip_schema_keywords(t.get("input_schema", {"type": "object"}))
                            if self._tool_schema_compat == "minimal"
                            else t.get("input_schema", {"type": "object"})
                        ),
                    },
                }
                for t in tools
            ]

        deadline = time.monotonic() + self._timeout_seconds
        retries = 0

        for attempt in range(self._max_retries + 1):
            if self._min_seconds_between_calls > 0:
                async with self._pace_lock:
                    if self._last_call_monotonic is not None:
                        elapsed = time.monotonic() - self._last_call_monotonic
                        wait_for = self._min_seconds_between_calls - elapsed
                        if wait_for > 0:
                            remaining = deadline - time.monotonic()
                            if wait_for >= remaining or remaining <= 0:
                                raise ProviderRateLimitError(
                                    "the model provider's rate limit was reached; try again later",
                                    retries=retries,
                                )
                            await self._sleep_fn(wait_for)
                    self._last_call_monotonic = time.monotonic()

            remaining_timeout = max(0.01, deadline - time.monotonic())
            try:
                async with httpx.AsyncClient(
                    base_url=self._base_url,
                    follow_redirects=False,
                    timeout=httpx.Timeout(remaining_timeout),
                    transport=self._transport,
                ) as client:
                    resp = await client.post("/chat/completions", json=payload, headers=headers)
            except httpx.TimeoutException as exc:
                raise ProviderRequestError("Model request timed out") from exc
            except httpx.HTTPError as exc:
                raise ProviderRequestError("Failed to connect to model endpoint") from exc

            if resp.status_code in (429, 503):
                if attempt < self._max_retries:
                    retry_after = parse_retry_after(resp.headers.get("retry-after"))
                    backoff = (
                        retry_after
                        if retry_after is not None
                        else min(20.0, (0.5 * (2**attempt)) + (0.25 * self._jitter_fn()))
                    )
                    remaining = deadline - time.monotonic()
                    if backoff >= remaining or remaining <= 0:
                        raise ProviderRateLimitError(
                            "the model provider's rate limit was reached; try again later",
                            retries=retries,
                        )
                    await self._sleep_fn(backoff)
                    retries += 1
                    continue
                raise ProviderRateLimitError(
                    "the model provider's rate limit was reached; try again later",
                    retries=retries,
                )

            if resp.status_code == 400 and "tool" in resp.text.lower():
                raise UnsupportedToolsError("this model does not support tool calling")

            if resp.status_code >= 400:
                safe_msg = _extract_safe_error_message(resp)
                if safe_msg:
                    raise ProviderRequestError(
                        f"Model endpoint returned HTTP {resp.status_code}: {safe_msg}"
                    )
                raise ProviderRequestError(f"Model endpoint returned HTTP {resp.status_code}")

            try:
                data = resp.json()
            except ValueError as exc:
                raise ProviderRequestError("Model endpoint returned invalid JSON") from exc

            choices = data.get("choices") or []
            if not choices or not isinstance(choices[0], dict):
                raise ProviderRequestError("Model endpoint returned no choices")

            choice0 = choices[0]
            finish_reason = choice0.get("finish_reason")
            if finish_reason is not None and str(finish_reason) not in ("", "stop", "tool_calls"):
                raise ProviderRequestError(
                    f"Model response was truncated or incomplete (finish_reason={finish_reason})"
                )

            message = choice0.get("message") or {}
            text = str(message.get("content") or "")

            tool_calls: list[LlmToolCall] = []
            seen_ids: set[str] = set()
            for idx, tc in enumerate(message.get("tool_calls") or []):
                if not isinstance(tc, dict):
                    continue
                fn = tc.get("function") or {}
                name = str(fn.get("name") or "")
                raw_args = fn.get("arguments")
                if isinstance(raw_args, dict):
                    parsed_args: dict[str, Any] = raw_args
                elif isinstance(raw_args, str):
                    if raw_args.strip() == "":
                        parsed_args = {}
                    else:
                        try:
                            loaded = json.loads(raw_args)
                            parsed_args = (
                                loaded
                                if isinstance(loaded, dict)
                                else {"__malformed_arguments__": raw_args}
                            )
                        except ValueError:
                            parsed_args = {"__malformed_arguments__": raw_args}
                else:
                    parsed_args = {}

                raw_id = tc.get("id")
                tc_id = (
                    str(raw_id).strip()
                    if raw_id is not None and str(raw_id).strip()
                    else _synth_tool_call_id(idx, name, parsed_args)
                )
                while tc_id in seen_ids:
                    tc_id = f"{tc_id}_{idx}"
                seen_ids.add(tc_id)

                tool_calls.append(
                    LlmToolCall(
                        id=tc_id,
                        name=name,
                        arguments=parsed_args,
                    )
                )

            usage_raw = data.get("usage") or {}
            usage = LlmUsage(
                input_tokens=int(usage_raw.get("prompt_tokens") or 0),
                output_tokens=int(usage_raw.get("completion_tokens") or 0),
            )
            return LlmResponse(
                text=text,
                tool_calls=tool_calls,
                usage=usage,
                provider_retries=retries,
            )

        raise ProviderRateLimitError(
            "the model provider's rate limit was reached; try again later",
            retries=retries,
        )
