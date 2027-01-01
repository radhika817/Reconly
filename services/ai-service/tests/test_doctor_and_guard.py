from __future__ import annotations

import json
import uuid
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from reconly_ai.config import ConfigError, Settings, classify_endpoint, load_settings
from reconly_ai.doctor import format_doctor_report, run_doctor_async
from reconly_ai.evalkit.replay import CASES_DIR, _load_cases
from reconly_ai.evalkit.scorer import aggregate_report, score_case
from reconly_ai.investigate import run_investigation
from reconly_ai.main import create_app
from reconly_ai.providers import OpenAICompatibleProvider
from reconly_ai.schemas import (
    InvestigateRequest,
    InvestigateResponse,
    StructuredAnswer,
    UsageMetrics,
)

ORG_ID = uuid.UUID("10000000-0000-4000-8000-000000000001")
EXC_ID = uuid.UUID("a0000000-0000-4000-8000-000000000001")
MSG_ID = uuid.UUID("40000000-0000-4000-8000-000000000004")


class _StubApiClient:
    async def call_tool(
        self,
        org_id: str,
        token: str,
        tool_name: str,
        raw_args: dict[str, Any],
    ) -> tuple[Any, dict[str, Any]]:
        _ = (org_id, token, tool_name, raw_args)
        raise AssertionError("No tool calls expected in rate-limit test")


@pytest.mark.parametrize(
    ("url", "expected_kind", "expected_host"),
    [
        ("http://localhost:11434/v1", "local", "localhost"),
        ("http://127.0.0.1:8080/v1", "local", "127.0.0.1"),
        ("http://127.0.1.5:8000/v1", "local", "127.0.1.5"),
        ("http://[::1]:11434/v1", "local", "::1"),
        ("http://host.docker.internal:11434/v1", "local", "host.docker.internal"),
        ("http://10.0.0.5:11434/v1", "local", "10.0.0.5"),
        ("http://172.16.0.10:11434/v1", "local", "172.16.0.10"),
        ("http://192.168.1.20:11434/v1", "local", "192.168.1.20"),
        ("http://ollama:11434/v1", "local", "ollama"),
        ("https://api.groq.com/openai/v1", "remote", "api.groq.com"),
        ("https://localhost.evil.com/v1", "remote", "localhost.evil.com"),
        ("https://127.0.0.1.nip.io/v1", "remote", "127.0.0.1.nip.io"),
        ("https://8.8.8.8/v1", "remote", "8.8.8.8"),
        ("https://172.32.0.1/v1", "remote", "172.32.0.1"),
    ],
)
def test_classify_endpoint_table(url: str, expected_kind: str, expected_host: str) -> None:
    kind, host = classify_endpoint(url)
    assert kind == expected_kind
    assert host == expected_host


@pytest.mark.parametrize(
    "bad_url",
    [
        "https://user:pass@localhost:11434/v1",
        "https://token@api.groq.com/openai/v1",
        "ftp://localhost:11434/v1",
    ],
)
def test_classify_endpoint_rejects_userinfo_and_bad_schemes(bad_url: str) -> None:
    with pytest.raises(ConfigError):
        classify_endpoint(bad_url)


def test_remote_endpoint_guard_and_healthz(caplog: pytest.LogCaptureFixture) -> None:
    with pytest.raises(ConfigError, match="leave this machine"):
        load_settings(
            {
                "AI_PROVIDER": "openai_compatible",
                "AI_BASE_URL": "https://api.groq.com/openai/v1",
                "AI_MODEL": "llama-3.3-70b-versatile",
            }
        )

    with pytest.raises(ConfigError, match="leave this machine"):
        load_settings(
            {
                "AI_PROVIDER": "anthropic",
                "AI_MODEL": "claude-3-5-sonnet",
                "ANTHROPIC_API_KEY": "test-key",
            }
        )

    allowed_remote = load_settings(
        {
            "AI_PROVIDER": "openai_compatible",
            "AI_BASE_URL": "https://api.groq.com/openai/v1",
            "AI_MODEL": "llama-3.3-70b-versatile",
            "AI_ALLOW_REMOTE_PROVIDER": "true",
            "AI_API_KEY": "secret-remote-key",
        }
    )
    assert allowed_remote.endpoint_kind == "remote"
    assert allowed_remote.endpoint_host == "api.groq.com"

    app = create_app(settings=allowed_remote)
    client = TestClient(app)
    res = client.get("/healthz")
    assert res.status_code == 200
    body = res.json()
    assert body["endpoint"] == "remote"
    assert "groq.com/openai/v1" not in json.dumps(body)
    assert "secret-remote-key" not in json.dumps(body)
    assert "secret-remote-key" not in caplog.text


@pytest.mark.asyncio
async def test_rate_limit_retries_and_pacing() -> None:
    sleeps: list[float] = []

    async def fake_sleep(sec: float) -> None:
        sleeps.append(sec)

    attempts = 0

    def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(429, headers={"Retry-After": "1"}, text="rate limited")
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": "OK"}}],
                "usage": {"prompt_tokens": 5, "completion_tokens": 2},
            },
        )

    provider = OpenAICompatibleProvider(
        base_url="http://localhost:11434/v1",
        model="llama3.2",
        timeout_seconds=10.0,
        min_seconds_between_calls=0.5,
        sleep_fn=fake_sleep,
        jitter_fn=lambda: 0.0,
        transport=httpx.MockTransport(handler),
    )

    resp1 = await provider.complete(
        messages=[{"role": "user", "content": "hi"}],
        tools=[],
        system="sys",
        max_tokens=16,
    )
    assert resp1.text == "OK"
    assert resp1.provider_retries == 1
    assert sleeps[0] == 1.0
    prev_count = len(sleeps)

    # Second call immediately triggers min_seconds_between_calls pacing sleep
    resp2 = await provider.complete(
        messages=[{"role": "user", "content": "hi"}],
        tools=[],
        system="sys",
        max_tokens=16,
    )
    assert resp2.provider_retries == 0
    assert len(sleeps) == prev_count + 1 and sleeps[-1] > 0.0


@pytest.mark.asyncio
async def test_rate_limit_exhausted_returns_insufficient_evidence_and_eval_counts() -> None:
    async def fake_sleep(_sec: float) -> None:
        return None

    def always_429(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, headers={"Retry-After": "1"}, text="too many requests")

    provider = OpenAICompatibleProvider(
        base_url="http://localhost:11434/v1",
        model="llama3.2",
        timeout_seconds=10.0,
        sleep_fn=fake_sleep,
        jitter_fn=lambda: 0.0,
        transport=httpx.MockTransport(always_429),
    )
    settings = Settings(
        api_base_url="http://localhost:4000",
        ai_provider="openai_compatible",
        ai_base_url="http://localhost:11434/v1",
        ai_model="llama3.2",
        anthropic_api_key=None,
        ai_allow_fake_provider=False,
        ai_max_tool_calls=6,
        ai_turn_timeout_seconds=10.0,
        ai_max_output_tokens=1500,
        ai_max_tool_result_chars=16000,
    )
    req = InvestigateRequest(
        exception_id=EXC_ID,
        org_id=ORG_ID,
        message_id=MSG_ID,
        token="valid-token-placeholder",  # noqa: S106
        question="Why did this happen?",
    )
    resp = await run_investigation(req, settings, provider, _StubApiClient())  # type: ignore[arg-type]
    assert resp.status == "insufficient_evidence"
    assert resp.provider_retries == 2
    assert "rate limit was reached" in resp.answer.limitations[0]

    case = _load_cases(CASES_DIR)[0]
    scored = score_case(case, resp)
    assert scored.provider_error is True
    assert "provider_rate_limit" in scored.failure_reasons
    report = aggregate_report(
        evidence_level="live",
        case_set_version=case.case_set_version,
        model="llama3.2",
        prompt_version="v1",
        timestamp="2027-01-01",
        source_note="test",
        cases=[scored],
    )
    assert report.overall.provider_errors == 1

    # Also verify non-rate-limit insufficient_evidence is not flagged as provider_error
    non_rl = InvestigateResponse(
        status="insufficient_evidence",
        answer=StructuredAnswer(summary="No data", limitations=["missing tool"]),
        usage=UsageMetrics(input_tokens=0, output_tokens=0),
        model="llama3.2",
        prompt_version="v1",
        latency_ms=1,
    )
    assert score_case(case, non_rl).provider_error is False


def _doctor_env(extra: dict[str, str] | None = None) -> dict[str, str]:
    base = {
        "AI_PROVIDER": "openai_compatible",
        "AI_BASE_URL": "https://api.groq.com/openai/v1",
        "AI_MODEL": "llama-3.3-70b-versatile",
        "AI_ALLOW_REMOTE_PROVIDER": "true",
        "AI_API_KEY": "sk-secret-test-key-never-print",
        "AI_TURN_TIMEOUT_SECONDS": "10",
    }
    if extra:
        base.update(extra)
    return base


@pytest.mark.asyncio
async def test_doctor_all_passing_and_never_prints_key() -> None:
    call_idx = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal call_idx
        if request.url.path.endswith("/models"):
            return httpx.Response(200, json={"data": [{"id": "llama-3.3-70b-versatile"}]})
        call_idx += 1
        if call_idx == 1:
            return httpx.Response(
                200,
                json={
                    "choices": [{"message": {"content": "OK"}}],
                    "usage": {"prompt_tokens": 4, "completion_tokens": 2},
                },
            )
        if call_idx == 2:
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {
                            "message": {
                                "content": None,
                                "tool_calls": [
                                    {
                                        "id": "call_1",
                                        "type": "function",
                                        "function": {
                                            "name": "get_time_zone_name",
                                            "arguments": '{"city":"Kolkata"}',
                                        },
                                    }
                                ],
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
                            "content": '{"status":"ok","reason":"ready","confidence":"high"}'
                        }
                    }
                ]
            },
        )

    res = await run_doctor_async(_doctor_env(), transport=httpx.MockTransport(handler))
    assert res.verdict == "Usable for the assistant"
    assert res.exit_code == 0
    rendered = format_doctor_report(res)
    assert "sk-secret-test-key-never-print" not in rendered
    assert "leave this machine" in rendered


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("scenario", "expected_verdict", "expected_code", "expected_check"),
    [
        ("401", "Not usable", 1, "authentication"),
        ("model_missing", "Partly usable", 0, "model_exists"),
        ("tools_400", "Partly usable", 0, "tool_calling"),
        ("tools_prose", "Partly usable", 0, "tool_calling"),
        ("tools_bad_args", "Partly usable", 0, "tool_calling"),
        ("bad_json", "Partly usable", 0, "structured_answer"),
        ("429_exhausted", "Not usable", 1, "chat_round_trip"),
        ("timeout", "Not usable", 1, "reachability"),
    ],
)
async def test_doctor_failure_matrix(
    scenario: str,
    expected_verdict: str,
    expected_code: int,
    expected_check: str,
) -> None:
    call_idx = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal call_idx
        if request.url.path.endswith("/models"):
            if scenario == "timeout":
                raise httpx.ReadTimeout("timed out")
            if scenario == "401":
                return httpx.Response(401, text="invalid key")
            if scenario == "model_missing":
                return httpx.Response(200, json={"data": [{"id": "other-model-a"}]})
            return httpx.Response(200, json={"data": [{"id": "llama-3.3-70b-versatile"}]})

        call_idx += 1
        if scenario == "429_exhausted":
            return httpx.Response(429, headers={"Retry-After": "0"}, text="rate limit")

        if call_idx == 1:
            return httpx.Response(200, json={"choices": [{"message": {"content": "OK"}}]})

        if call_idx == 2:
            if scenario == "tools_400":
                return httpx.Response(400, text="tool calling is not supported")
            if scenario == "tools_prose":
                return httpx.Response(
                    200, json={"choices": [{"message": {"content": "Asia/Kolkata"}}]}
                )
            if scenario == "tools_bad_args":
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
                                                "name": "get_time_zone_name",
                                                "arguments": "{not json",
                                            },
                                        }
                                    ]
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
                                "tool_calls": [
                                    {
                                        "id": "c1",
                                        "type": "function",
                                        "function": {
                                            "name": "get_time_zone_name",
                                            "arguments": '{"city":"Kolkata"}',
                                        },
                                    }
                                ]
                            }
                        }
                    ]
                },
            )

        if scenario == "bad_json":
            return httpx.Response(
                200, json={"choices": [{"message": {"content": "not json at all"}}]}
            )
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": '{"status":"ok","reason":"ready","confidence":"high"}'
                        }
                    }
                ]
            },
        )

    res = await run_doctor_async(_doctor_env(), transport=httpx.MockTransport(handler))
    assert res.verdict == expected_verdict
    assert res.exit_code == expected_code
    assert any(c.name == expected_check and c.status == "FAIL" for c in res.checks)
    assert "sk-secret-test-key-never-print" not in format_doctor_report(res)


@pytest.mark.asyncio
async def test_doctor_remote_without_allow_flag() -> None:
    res = await run_doctor_async(
        {
            "AI_PROVIDER": "openai_compatible",
            "AI_BASE_URL": "https://api.groq.com/openai/v1",
            "AI_MODEL": "llama-3.3-70b-versatile",
        }
    )
    assert res.verdict == "Not usable"
    assert res.exit_code == 1
    assert res.checks[0].name == "config" and res.checks[0].status == "FAIL"
