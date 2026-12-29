from __future__ import annotations

import json
import re
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any

from anthropic import AsyncAnthropic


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
