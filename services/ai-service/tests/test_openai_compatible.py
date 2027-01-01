from __future__ import annotations

import json
import uuid
from typing import Any

import httpx
import pytest

from reconly_ai.config import ConfigError, Settings, load_settings
from reconly_ai.investigate import run_investigation
from reconly_ai.main import create_app
from reconly_ai.providers import OpenAICompatibleProvider
from reconly_ai.schemas import InvestigateRequest

ORG_ID = uuid.UUID("10000000-0000-4000-8000-000000000001")
EXC_ID = uuid.UUID("a0000000-0000-4000-8000-000000000001")
MSG_ID = uuid.UUID("40000000-0000-4000-8000-000000000004")
TC_ID = "00000000-0000-4000-8000-000000000001"


class _MockApiClient:
    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []

    async def call_tool(
        self,
        org_id: str,
        token: str,
        tool_name: str,
        raw_args: dict[str, Any],
    ) -> tuple[Any, dict[str, Any]]:
        from reconly_ai.schemas import ToolCallRecord
        from reconly_ai.tools import TOOL_ARG_MODELS

        _ = (org_id, token)
        self.calls.append((tool_name, raw_args))
        arg_model = TOOL_ARG_MODELS.get(tool_name)
        if arg_model is None:
            return (
                ToolCallRecord(tool=tool_name, args={}, status="error"),
                {"error": "unknown_tool", "message": f"Unknown tool: {tool_name}"},
            )
        try:
            arg_model.model_validate(raw_args)
        except Exception:
            return (
                ToolCallRecord(tool=tool_name, args={}, status="error"),
                {"error": "invalid_arguments", "message": "Invalid arguments"},
            )

        envelope = {
            "toolCallId": TC_ID,
            "tool": tool_name,
            "data": {"outcome": "FEE_OR_TAX_DIFFERENCE", "currency": "INR"},
            "truncated": False,
        }
        return (
            ToolCallRecord(
                tool_call_id=TC_ID,
                tool=tool_name,
                args=raw_args,
                status="ok",
                truncated=False,
                envelope=envelope,
            ),
            envelope,
        )


def _settings(timeout: float = 30.0) -> Settings:
    return Settings(
        api_base_url="http://localhost:4000",
        ai_provider="openai_compatible",
        ai_model="local-test-model",
        anthropic_api_key=None,
        ai_allow_fake_provider=False,
        ai_max_tool_calls=6,
        ai_turn_timeout_seconds=timeout,
        ai_max_output_tokens=1000,
        ai_max_tool_result_chars=16000,
        ai_base_url="http://localhost:11434/v1",
        ai_api_key="super-secret-local-key-999",
    )


def _req() -> InvestigateRequest:
    return InvestigateRequest(
        org_id=ORG_ID,
        exception_id=EXC_ID,
        message_id=MSG_ID,
        token="scoped-bearer-token-value",  # noqa: S106
        question="Why did this happen?",
    )


def _valid_answer_dict() -> dict[str, Any]:
    return {
        "summary": "Fee difference on exception.",
        "findings": [
            {
                "claim": "Outcome is FEE_OR_TAX_DIFFERENCE.",
                "evidence": [{"tool_call_id": TC_ID, "field": "data.outcome"}],
            }
        ],
        "possible_causes": [
            {"cause": "Gateway fee deduction.", "likelihood": "high", "supporting_findings": [0]}
        ],
        "next_steps": ["Verify settlement statement."],
        "draft_note": "Verified FEE_OR_TAX_DIFFERENCE.",
        "limitations": [],
    }


def test_config_validation_for_openai_compatible() -> None:
    with pytest.raises(ConfigError, match="AI_MODEL"):
        load_settings({"AI_PROVIDER": "openai_compatible"})

    with pytest.raises(ConfigError, match="credentials"):
        load_settings(
            {
                "AI_PROVIDER": "openai_compatible",
                "AI_MODEL": "m1",
                "AI_BASE_URL": "http://user:pass@localhost:11434/v1",
            }
        )

    with pytest.raises(ConfigError, match="http"):
        load_settings(
            {
                "AI_PROVIDER": "openai_compatible",
                "AI_MODEL": "m1",
                "AI_BASE_URL": "file:///etc/passwd",
            }
        )

    cfg = load_settings({"AI_PROVIDER": "openai_compatible", "AI_MODEL": "m1"})
    assert cfg.ai_base_url == "http://localhost:11434/v1"
    assert cfg.ai_api_key is None


def test_healthz_reports_provider_and_model_only() -> None:
    from fastapi.testclient import TestClient

    app = create_app(settings=_settings())
    client = TestClient(app)
    resp = client.get("/healthz")
    assert resp.status_code == 200
    assert resp.json() == {
        "status": "ok",
        "provider": "openai_compatible",
        "model": "local-test-model",
        "prompt_version": "v1",
        "endpoint": "local",
    }


@pytest.mark.asyncio
async def test_openai_compatible_happy_path_string_and_object_args() -> None:
    turn = 0
    seen_auth: list[str | None] = []

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal turn
        seen_auth.append(request.headers.get("authorization"))
        turn += 1
        if turn == 1:
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {
                            "message": {
                                "role": "assistant",
                                "content": None,
                                "tool_calls": [
                                    {
                                        "id": "call_1",
                                        "type": "function",
                                        "function": {
                                            "name": "get_exception_details",
                                            "arguments": json.dumps({"exception_id": str(EXC_ID)}),
                                        },
                                    },
                                    {
                                        "id": "call_2",
                                        "type": "function",
                                        "function": {
                                            "name": "get_related_transactions",
                                            "arguments": {"exception_id": str(EXC_ID)},
                                        },
                                    },
                                ],
                            }
                        }
                    ],
                    "usage": {"prompt_tokens": 111, "completion_tokens": 22},
                },
            )
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "role": "assistant",
                            "content": json.dumps(_valid_answer_dict()),
                        }
                    }
                ],
            },
        )

    provider = OpenAICompatibleProvider(
        base_url="http://localhost:11434/v1",
        model="local-test-model",
        api_key="super-secret-local-key-999",
        transport=httpx.MockTransport(handler),
    )
    api_client = _MockApiClient()
    resp = await run_investigation(_req(), _settings(), provider, api_client)  # type: ignore[arg-type]
    assert resp.status == "ok"
    assert resp.usage.input_tokens == 111
    assert resp.usage.output_tokens == 22
    assert len(resp.resolved_citations) == 1
    assert seen_auth == [
        "Bearer super-secret-local-key-999",
        "Bearer super-secret-local-key-999",
    ]
    assert "super-secret-local-key-999" not in resp.model_dump_json()


@pytest.mark.asyncio
async def test_openai_compatible_malformed_args_and_unknown_tool_counted_against_cap() -> None:
    turn = 0

    def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal turn
        turn += 1
        if turn == 1:
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {
                            "message": {
                                "role": "assistant",
                                "tool_calls": [
                                    {
                                        "id": "call_bad",
                                        "type": "function",
                                        "function": {
                                            "name": "get_exception_details",
                                            "arguments": "{not-valid-json",
                                        },
                                    },
                                    {
                                        "id": "call_unk",
                                        "type": "function",
                                        "function": {
                                            "name": "delete_everything",
                                            "arguments": "{}",
                                        },
                                    },
                                    {
                                        "id": "call_good",
                                        "type": "function",
                                        "function": {
                                            "name": "get_exception_details",
                                            "arguments": json.dumps({"exception_id": str(EXC_ID)}),
                                        },
                                    },
                                ],
                            }
                        }
                    ]
                },
            )
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": json.dumps(_valid_answer_dict())}}]},
        )

    provider = OpenAICompatibleProvider(
        base_url="http://localhost:11434/v1",
        model="local-test-model",
        transport=httpx.MockTransport(handler),
    )
    resp = await run_investigation(_req(), _settings(), provider, _MockApiClient())  # type: ignore[arg-type]
    assert resp.status == "ok"
    assert [tc.status for tc in resp.tool_calls] == ["error", "error", "ok"]


@pytest.mark.asyncio
async def test_openai_compatible_unsupported_tools_and_no_tool_calls() -> None:
    def http_400_tools(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(400, json={"error": "model does not support tools"})

    p1 = OpenAICompatibleProvider(
        base_url="http://localhost:11434/v1",
        model="no-tools-model",
        transport=httpx.MockTransport(http_400_tools),
    )
    r1 = await run_investigation(_req(), _settings(), p1, _MockApiClient())  # type: ignore[arg-type]
    assert r1.status == "insufficient_evidence"
    assert "this model does not support tool calling" in r1.answer.limitations

    def no_tool_calls(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"role": "assistant", "content": "I think it is fine."}}]
            },
        )

    p2 = OpenAICompatibleProvider(
        base_url="http://localhost:11434/v1",
        model="no-tools-model",
        transport=httpx.MockTransport(no_tool_calls),
    )
    r2 = await run_investigation(_req(), _settings(), p2, _MockApiClient())  # type: ignore[arg-type]
    assert r2.status == "insufficient_evidence"
    assert "this model does not support tool calling" in r2.answer.limitations


@pytest.mark.asyncio
async def test_openai_compatible_http_500_timeout_and_connect_error_never_leak_key() -> None:
    secret = "super-secret-local-key-999"  # noqa: S105

    def raise_500(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, text="internal failure")

    def raise_timeout(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out", request=request)

    def raise_conn(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    for fn in (raise_500, raise_timeout, raise_conn):
        p = OpenAICompatibleProvider(
            base_url="http://localhost:11434/v1",
            model="local-test-model",
            api_key=secret,
            transport=httpx.MockTransport(fn),
        )
        r = await run_investigation(_req(), _settings(), p, _MockApiClient())  # type: ignore[arg-type]
        assert r.status == "insufficient_evidence"
        dumped = r.model_dump_json()
        assert secret not in dumped
        assert "Traceback" not in dumped


@pytest.mark.asyncio
async def test_openai_compatible_code_fence_and_extra_text_repair() -> None:
    turn = 0

    def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal turn
        turn += 1
        if turn == 1:
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {
                            "message": {
                                "tool_calls": [
                                    {
                                        "id": "c1",
                                        "type": "function",
                                        "function": {
                                            "name": "get_exception_details",
                                            "arguments": json.dumps({"exception_id": str(EXC_ID)}),
                                        },
                                    }
                                ]
                            }
                        }
                    ]
                },
            )
        if turn == 2:
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {
                            "message": {
                                "content": (
                                    "Here is my analysis:\n" + json.dumps(_valid_answer_dict())
                                )
                            }
                        }
                    ]
                },
            )
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": "```json\n" + json.dumps(_valid_answer_dict()) + "\n```"
                        }
                    }
                ]
            },
        )

    p = OpenAICompatibleProvider(
        base_url="http://localhost:11434/v1",
        model="local-test-model",
        transport=httpx.MockTransport(handler),
    )
    r = await run_investigation(_req(), _settings(), p, _MockApiClient())  # type: ignore[arg-type]
    assert r.status == "ok"
    assert r.repair_used is True
