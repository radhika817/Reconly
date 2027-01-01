from __future__ import annotations

import json
import uuid
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from reconly_ai.config import Settings, load_settings
from reconly_ai.doctor import format_doctor_report, run_doctor_async
from reconly_ai.investigate import run_investigation
from reconly_ai.main import create_app
from reconly_ai.providers import OpenAICompatibleProvider, ProviderRequestError
from reconly_ai.schemas import InvestigateRequest, ToolCallRecord
from reconly_ai.tools import TOOL_ARG_MODELS

ORG_ID = uuid.UUID("10000000-0000-4000-8000-000000000001")
EXC_ID = uuid.UUID("a0000000-0000-4000-8000-000000000001")
MSG_ID = uuid.UUID("40000000-0000-4000-8000-000000000004")


def _gemini_settings(compat: str = "minimal") -> Settings:
    return Settings(
        api_base_url="http://localhost:4000",
        ai_provider="openai_compatible",
        ai_base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        ai_model="gemini-test-model",
        anthropic_api_key=None,
        ai_allow_fake_provider=False,
        ai_allow_remote_provider=True,
        ai_tool_schema_compat="minimal" if compat == "minimal" else "standard",
        ai_max_tool_calls=8,
        ai_turn_timeout_seconds=10.0,
        ai_max_output_tokens=1500,
        ai_max_tool_result_chars=16000,
    )


class _StubApiClient:
    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []

    async def call_tool(
        self,
        org_id: str,
        token: str,
        tool_name: str,
        raw_args: dict[str, Any],
    ) -> tuple[ToolCallRecord, dict[str, Any]]:
        _ = (org_id, token)
        self.calls.append((tool_name, raw_args))
        arg_model = TOOL_ARG_MODELS.get(tool_name)
        if arg_model is None:
            return (
                ToolCallRecord(tool=tool_name, args={}, status="error"),
                {"error": "unknown_tool", "message": "Unknown tool"},
            )
        arg_model.model_validate(raw_args)
        tc_id = f"tc-{len(self.calls)}"
        envelope = {
            "toolCallId": tc_id,
            "tool": tool_name,
            "data": {"outcome": "FEE_OR_TAX_DIFFERENCE", "currency": "INR", "diffMinor": "-236"},
            "truncated": False,
        }
        return (
            ToolCallRecord(
                tool_call_id=tc_id,
                tool=tool_name,
                args=raw_args,
                status="ok",
                truncated=False,
                envelope=envelope,
            ),
            envelope,
        )


@pytest.mark.asyncio
async def test_gemini_missing_id_null_content_and_arg_shapes() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "finish_reason": "tool_calls",
                        "message": {
                            "content": None,
                            "tool_calls": [
                                {
                                    "type": "function",
                                    "function": {
                                        "name": "get_exception_details",
                                        "arguments": json.dumps({"exception_id": str(EXC_ID)}),
                                    },
                                },
                                {
                                    "type": "function",
                                    "function": {
                                        "name": "get_related_transactions",
                                        "arguments": {"exception_id": str(EXC_ID)},
                                    },
                                },
                                {
                                    "type": "function",
                                    "function": {
                                        "name": "no_arg_helper",
                                        "arguments": "",
                                    },
                                },
                            ],
                        },
                    }
                ]
            },
        )

    provider = OpenAICompatibleProvider(
        base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        model="gemini-test-model",
        api_key="test-key",
        transport=httpx.MockTransport(handler),
    )
    resp = await provider.complete(
        messages=[{"role": "user", "content": "Investigate"}],
        tools=[],
        system="sys",
        max_tokens=256,
    )
    assert resp.text == ""
    assert len(resp.tool_calls) == 3
    ids = [tc.id for tc in resp.tool_calls]
    assert len(set(ids)) == 3
    assert ids[0].startswith("call_0_")
    assert ids[1].startswith("call_1_")
    assert ids[2].startswith("call_2_")
    assert resp.tool_calls[0].arguments == {"exception_id": str(EXC_ID)}
    assert resp.tool_calls[1].arguments == {"exception_id": str(EXC_ID)}
    assert resp.tool_calls[2].arguments == {}
    assert resp.usage.input_tokens == 0
    assert resp.usage.output_tokens == 0


@pytest.mark.asyncio
async def test_gemini_multi_tool_calls_count_against_cap_in_order() -> None:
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
                            "finish_reason": "tool_calls",
                            "message": {
                                "tool_calls": [
                                    {
                                        "type": "function",
                                        "function": {
                                            "name": "get_exception_details",
                                            "arguments": json.dumps({"exception_id": str(EXC_ID)}),
                                        },
                                    },
                                    {
                                        "type": "function",
                                        "function": {
                                            "name": "get_related_transactions",
                                            "arguments": json.dumps({"exception_id": str(EXC_ID)}),
                                        },
                                    },
                                ]
                            },
                        }
                    ]
                },
            )
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "finish_reason": "stop",
                        "message": {
                            "content": json.dumps(
                                {
                                    "summary": "Fee/tax diff.",
                                    "findings": [
                                        {
                                            "claim": "Outcome is FEE_OR_TAX_DIFFERENCE.",
                                            "evidence": [
                                                {"tool_call_id": "tc-1", "field": "data.outcome"}
                                            ],
                                        }
                                    ],
                                    "possible_causes": [],
                                    "next_steps": [],
                                    "draft_note": "",
                                    "limitations": [],
                                }
                            )
                        },
                    }
                ]
            },
        )

    provider = OpenAICompatibleProvider(
        base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        model="gemini-test-model",
        api_key="test-key",
        transport=httpx.MockTransport(handler),
    )
    api_client = _StubApiClient()
    req = InvestigateRequest(
        exception_id=EXC_ID,
        org_id=ORG_ID,
        message_id=MSG_ID,
        token="valid-token-placeholder",  # noqa: S106
        question="Explain",
    )
    resp = await run_investigation(req, _gemini_settings(), provider, api_client)  # type: ignore[arg-type]
    assert resp.status == "ok"
    assert [c[0] for c in api_client.calls] == [
        "get_exception_details",
        "get_related_transactions",
    ]
    assert len(resp.tool_calls) == 2


@pytest.mark.asyncio
async def test_gemini_truncated_finish_reason_fails_cleanly() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "finish_reason": "length",
                        "message": {"content": '{"summary": "partial'},
                    }
                ]
            },
        )

    provider = OpenAICompatibleProvider(
        base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        model="gemini-test-model",
        api_key="test-key",
        transport=httpx.MockTransport(handler),
    )
    req = InvestigateRequest(
        exception_id=EXC_ID,
        org_id=ORG_ID,
        message_id=MSG_ID,
        token="valid-token-placeholder",  # noqa: S106
        question="Explain",
    )
    resp = await run_investigation(req, _gemini_settings(), provider, _StubApiClient())  # type: ignore[arg-type]
    assert resp.status == "insufficient_evidence"
    assert any("finish_reason=length" in lim for lim in resp.answer.limitations)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "body", "expected_snippet"),
    [
        (400, [{"error": {"message": "Invalid schema field"}}], "Invalid schema field"),
        (404, {"error": {"message": "Model not found"}}, "Model not found"),
    ],
)
async def test_gemini_error_body_list_and_nested_object_safe(
    status: int,
    body: Any,
    expected_snippet: str,
) -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json=body)

    provider = OpenAICompatibleProvider(
        base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        model="gemini-test-model",
        api_key="secret-gemini-key",
        transport=httpx.MockTransport(handler),
    )
    with pytest.raises(ProviderRequestError) as exc_info:
        await provider.complete(
            messages=[{"role": "user", "content": "hi"}],
            tools=[],
            system="sys",
            max_tokens=32,
        )
    msg = str(exc_info.value)
    assert expected_snippet in msg
    assert "secret-gemini-key" not in msg


@pytest.mark.asyncio
@pytest.mark.parametrize("compat_mode", ["standard", "minimal"])
async def test_tool_schema_compat_modes_and_doctor(compat_mode: str) -> None:
    seen_param_keys: set[str] = set()

    def collect_keys(node: Any) -> None:
        if isinstance(node, dict):
            for k, v in node.items():
                seen_param_keys.add(k)
                collect_keys(v)
        elif isinstance(node, list):
            for item in node:
                collect_keys(item)

    call_idx = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal call_idx
        if request.url.path.endswith("/models"):
            return httpx.Response(200, json={"data": [{"id": "gemini-test-model"}]})
        payload = json.loads(request.content.decode("utf-8"))
        for t in payload.get("tools") or []:
            collect_keys(t.get("function", {}).get("parameters", {}))
        call_idx += 1
        if call_idx == 1:
            return httpx.Response(200, json={"choices": [{"message": {"content": "OK"}}]})
        if call_idx == 2:
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {
                            "finish_reason": "tool_calls",
                            "message": {
                                "content": None,
                                "tool_calls": [
                                    {
                                        "type": "function",
                                        "function": {
                                            "name": "get_time_zone_name",
                                            "arguments": '{"city":"Kolkata"}',
                                        },
                                    }
                                ],
                            },
                        }
                    ]
                },
            )
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "finish_reason": "stop",
                        "message": {
                            "content": '{"status":"ok","reason":"ready","confidence":"high"}'
                        },
                    }
                ]
            },
        )

    env = {
        "AI_PROVIDER": "openai_compatible",
        "AI_BASE_URL": "https://generativelanguage.googleapis.com/v1beta/openai",
        "AI_MODEL": "gemini-test-model",
        "AI_ALLOW_REMOTE_PROVIDER": "true",
        "AI_API_KEY": "sk-test-hidden",
        "AI_TOOL_SCHEMA_COMPAT": compat_mode,
    }
    cfg = load_settings(env)
    assert cfg.ai_tool_schema_compat == compat_mode

    res = await run_doctor_async(env, transport=httpx.MockTransport(handler))
    assert res.verdict == "Usable for the assistant"
    rendered = format_doctor_report(res)
    assert f"schema_compat={compat_mode}" in rendered
    if compat_mode == "minimal":
        assert "additionalProperties" not in seen_param_keys
        assert "$schema" not in seen_param_keys
        assert "title" not in seen_param_keys
        assert "default" not in seen_param_keys
        assert "examples" not in seen_param_keys
    else:
        assert "additionalProperties" in seen_param_keys


def test_gemini_style_e2e_app_investigate() -> None:
    tc_id = "11111111-1111-4111-8111-111111111111"

    def api_handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith(f"/exceptions/{EXC_ID}"):
            return httpx.Response(
                200,
                json={
                    "toolCallId": tc_id,
                    "tool": "get_exception_details",
                    "data": {"outcome": "FEE_OR_TAX_DIFFERENCE", "currency": "INR"},
                    "truncated": False,
                },
            )
        return httpx.Response(404, json={"error": "not_found"})

    model_calls = 0

    def model_handler(_request: httpx.Request) -> httpx.Response:
        nonlocal model_calls
        model_calls += 1
        if model_calls == 1:
            return httpx.Response(429, headers={"Retry-After": "0"}, text="rate limited")
        if model_calls == 2:
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {
                            "finish_reason": "tool_calls",
                            "message": {
                                "content": None,
                                "tool_calls": [
                                    {
                                        "type": "function",
                                        "function": {
                                            "name": "get_exception_details",
                                            "arguments": json.dumps({"exception_id": str(EXC_ID)}),
                                        },
                                    }
                                ],
                            },
                        }
                    ]
                },
            )
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "finish_reason": "stop",
                        "message": {
                            "content": json.dumps(
                                {
                                    "summary": "Fee and tax variance on settlement.",
                                    "findings": [
                                        {
                                            "claim": "Exception outcome is FEE_OR_TAX_DIFFERENCE.",
                                            "evidence": [
                                                {"tool_call_id": tc_id, "field": "data.outcome"}
                                            ],
                                        }
                                    ],
                                    "possible_causes": [],
                                    "next_steps": ["Verify gateway fee schedule."],
                                    "draft_note": "",
                                    "limitations": [],
                                }
                            )
                        },
                    }
                ]
            },
        )

    provider = OpenAICompatibleProvider(
        base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        model="gemini-test-model",
        api_key="test-key",
        tool_schema_compat="minimal",
        jitter_fn=lambda: 0.0,
        transport=httpx.MockTransport(model_handler),
    )
    app = create_app(
        settings=_gemini_settings("minimal"),
        provider=provider,
        api_transport=httpx.MockTransport(api_handler),
    )
    client = TestClient(app)
    res = client.post(
        "/v1/investigate",
        json={
            "exception_id": str(EXC_ID),
            "org_id": str(ORG_ID),
            "message_id": str(MSG_ID),
            "token": "scoped-jwt-placeholder",
            "question": "Why did this exception occur?",
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert body["provider_retries"] == 1
    assert len(body["resolved_citations"]) == 1
    assert body["resolved_citations"][0]["value"] == "FEE_OR_TAX_DIFFERENCE"

