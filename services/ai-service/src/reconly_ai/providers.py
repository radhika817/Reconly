from __future__ import annotations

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
