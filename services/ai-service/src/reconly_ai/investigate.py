from __future__ import annotations

import asyncio
import json
import time
from importlib import resources
from typing import Any

from pydantic import ValidationError

from reconly_ai.citation import validate_and_resolve_citations
from reconly_ai.config import PROMPT_VERSION, Settings
from reconly_ai.providers import (
    LlmProvider,
    ProviderRateLimitError,
    ProviderRequestError,
    UnsupportedToolsError,
)
from reconly_ai.sanitize import format_tool_result_for_model, strip_control_chars
from reconly_ai.schemas import (
    InvestigateRequest,
    InvestigateResponse,
    ResolvedCitation,
    StructuredAnswer,
    ToolCallRecord,
    ToolCallSummary,
    UsageMetrics,
)
from reconly_ai.tools import TOOL_DEFINITIONS, ApiAccessRevokedError, ApiToolClient


def load_system_prompt() -> str:
    return (
        resources.files("reconly_ai.prompts").joinpath("system_v1.txt").read_text(encoding="utf-8")
    )


def _strip_single_code_fence(raw: str) -> str:
    text = raw.strip()
    if text.startswith("```"):
        lines = text.splitlines()
        if len(lines) >= 3 and lines[-1].strip() == "```":
            return "\n".join(lines[1:-1]).strip()
    return text


def _parse_and_validate_answer(
    raw_text: str,
    recorded_calls: list[ToolCallRecord],
) -> tuple[StructuredAnswer | None, list[ResolvedCitation], list[str]]:
    cleaned = _strip_single_code_fence(raw_text)
    if not cleaned:
        return None, [], ["Model returned an empty response instead of JSON"]

    try:
        parsed_json = json.loads(cleaned)
    except json.JSONDecodeError as exc:
        return None, [], [f"Response is not valid JSON: {exc.msg}"]

    try:
        answer = StructuredAnswer.model_validate(parsed_json)
    except ValidationError as exc:
        errs = [f"{'.'.join(str(p) for p in e['loc']) or 'root'}: {e['msg']}" for e in exc.errors()]
        return None, [], errs[:10]

    resolved, citation_errors = validate_and_resolve_citations(answer, recorded_calls)
    if citation_errors:
        return None, [], citation_errors[:10]

    return answer, resolved, []


def _insufficient_response(
    limitations: list[str],
    recorded_calls: list[ToolCallRecord],
    total_in: int,
    total_out: int,
    model_name: str,
    started_at: float,
    summary_text: str = "Insufficient validated evidence to produce a reliable explanation.",
    repair_used: bool = False,
    provider_retries: int = 0,
) -> InvestigateResponse:
    safe_limitations = [strip_control_chars(lim)[:300] for lim in limitations[:10]]
    return InvestigateResponse(
        status="insufficient_evidence",
        answer=StructuredAnswer(
            summary=summary_text[:1000],
            findings=[],
            possible_causes=[],
            next_steps=[
                "Inspect the underlying exception records and rule explanation directly in Reconly."
            ],
            draft_note="",
            limitations=safe_limitations,
        ),
        resolved_citations=[],
        tool_calls=[
            ToolCallSummary(
                tool=r.tool,
                status=r.status,
                toolCallId=r.tool_call_id,
                truncated=r.truncated,
            )
            for r in recorded_calls
        ],
        usage=UsageMetrics(input_tokens=total_in, output_tokens=total_out),
        model=model_name,
        prompt_version=PROMPT_VERSION,
        latency_ms=max(0, int((time.monotonic() - started_at) * 1000)),
        repair_used=repair_used,
        provider_retries=provider_retries,
    )


async def run_investigation(
    req: InvestigateRequest,
    settings: Settings,
    provider: LlmProvider,
    api_client: ApiToolClient,
) -> InvestigateResponse:
    started_at = time.monotonic()
    system_prompt = load_system_prompt()

    safe_question = strip_control_chars(req.question)
    locale_line = f"\nLocale: {strip_control_chars(req.locale)}" if req.locale else ""
    initial_user_content = (
        f"Target exception_id: {req.exception_id}\n"
        f"Target org_id: {req.org_id}{locale_line}\n\n"
        f'<analyst_question untrusted_data="true">\n{safe_question}\n</analyst_question>'
    )

    messages: list[dict[str, Any]] = [
        {"role": "user", "content": initial_user_content},
    ]

    recorded_calls: list[ToolCallRecord] = []
    total_in = 0
    total_out = 0
    calls_used = 0
    provider_retries = 0
    cap_hit = False

    async def _loop() -> InvestigateResponse:
        nonlocal total_in, total_out, calls_used, cap_hit, provider_retries

        while True:
            try:
                llm_resp = await provider.complete(
                    messages=messages,
                    tools=TOOL_DEFINITIONS,
                    system=system_prompt,
                    max_tokens=settings.ai_max_output_tokens,
                )
            except UnsupportedToolsError:
                return _insufficient_response(
                    limitations=["this model does not support tool calling"],
                    recorded_calls=recorded_calls,
                    total_in=total_in,
                    total_out=total_out,
                    model_name=provider.model_name,
                    started_at=started_at,
                    provider_retries=provider_retries,
                )
            except ProviderRateLimitError as exc:
                provider_retries += exc.retries
                return _insufficient_response(
                    limitations=["the model provider's rate limit was reached; try again later"],
                    recorded_calls=recorded_calls,
                    total_in=total_in,
                    total_out=total_out,
                    model_name=provider.model_name,
                    started_at=started_at,
                    provider_retries=provider_retries,
                )
            except ProviderRequestError as exc:
                return _insufficient_response(
                    limitations=[str(exc)],
                    recorded_calls=recorded_calls,
                    total_in=total_in,
                    total_out=total_out,
                    model_name=provider.model_name,
                    started_at=started_at,
                    provider_retries=provider_retries,
                )
            total_in += llm_resp.usage.input_tokens
            total_out += llm_resp.usage.output_tokens
            provider_retries += llm_resp.provider_retries

            if (
                not llm_resp.tool_calls
                and calls_used == 0
                and getattr(provider, "requires_tool_support", False)
            ):
                return _insufficient_response(
                    limitations=["this model does not support tool calling"],
                    recorded_calls=recorded_calls,
                    total_in=total_in,
                    total_out=total_out,
                    model_name=provider.model_name,
                    started_at=started_at,
                )

            if llm_resp.tool_calls:
                remaining = settings.ai_max_tool_calls - calls_used
                if remaining <= 0:
                    cap_hit = True
                    break

                batch = llm_resp.tool_calls[:remaining]
                overflow = llm_resp.tool_calls[remaining:]
                calls_used += len(batch)

                # Record assistant tool_use turn
                messages.append(
                    {
                        "role": "assistant",
                        "content": [
                            {
                                "type": "tool_use",
                                "id": tc.id,
                                "name": tc.name,
                                "input": tc.arguments,
                            }
                            for tc in llm_resp.tool_calls
                        ],
                    }
                )

                # Execute batch concurrently
                results = await asyncio.gather(
                    *[
                        api_client.call_tool(
                            org_id=str(req.org_id),
                            token=req.token,
                            tool_name=tc.name,
                            raw_args=tc.arguments,
                        )
                        for tc in batch
                    ]
                )

                tool_result_blocks: list[dict[str, Any]] = []
                for tc, (record, payload) in zip(batch, results, strict=True):
                    recorded_calls.append(record)
                    block_id = record.tool_call_id or tc.id
                    formatted, _ = format_tool_result_for_model(
                        block_id,
                        payload,
                        settings.ai_max_tool_result_chars,
                    )
                    tool_result_blocks.append(
                        {
                            "type": "tool_result",
                            "tool_use_id": tc.id,
                            "content": formatted,
                        }
                    )

                for tc in overflow:
                    recorded_calls.append(ToolCallRecord(tool=tc.name, args={}, status="denied"))
                    tool_result_blocks.append(
                        {
                            "type": "tool_result",
                            "tool_use_id": tc.id,
                            "content": (
                                f"Tool budget limit ({settings.ai_max_tool_calls}) reached; "
                                "do not call more tools and finalize your JSON answer now."
                            ),
                        }
                    )

                messages.append({"role": "user", "content": tool_result_blocks})

                if overflow or calls_used >= settings.ai_max_tool_calls:
                    cap_hit = True
                    # Ask model once to finalize with what it has
                    final_resp = await provider.complete(
                        messages=messages
                        + [
                            {
                                "role": "user",
                                "content": (
                                    f"Tool call cap ({settings.ai_max_tool_calls}) reached. "
                                    "Produce your final JSON answer now using only the "
                                    "evidence already gathered."
                                ),
                            }
                        ],
                        tools=[],
                        system=system_prompt,
                        max_tokens=settings.ai_max_output_tokens,
                    )
                    total_in += final_resp.usage.input_tokens
                    total_out += final_resp.usage.output_tokens
                    provider_retries += final_resp.provider_retries
                    candidate_text = final_resp.text
                    break
                continue

            candidate_text = llm_resp.text
            break

        # Validate & allow 1 repair retry
        repair_used = False
        answer, resolved, errors = _parse_and_validate_answer(candidate_text, recorded_calls)
        if answer is None:
            repair_used = True
            repair_prompt = (
                "Your previous response failed validation:\n- "
                + "\n- ".join(errors)
                + "\nReturn ONLY a corrected JSON object matching the schema and citing only "
                "tool_call_id values and fields returned in this turn."
            )
            repair_resp = await provider.complete(
                messages=messages
                + [
                    {"role": "assistant", "content": candidate_text or "{}"},
                    {"role": "user", "content": repair_prompt},
                ],
                tools=[],
                system=system_prompt,
                max_tokens=settings.ai_max_output_tokens,
            )
            total_in += repair_resp.usage.input_tokens
            total_out += repair_resp.usage.output_tokens
            provider_retries += repair_resp.provider_retries
            answer, resolved, errors = _parse_and_validate_answer(repair_resp.text, recorded_calls)

        if answer is None:
            lims = list(errors)
            if cap_hit:
                lims.append(f"Tool call limit ({settings.ai_max_tool_calls}) reached.")
            return _insufficient_response(
                limitations=lims,
                recorded_calls=recorded_calls,
                total_in=total_in,
                total_out=total_out,
                model_name=provider.model_name,
                started_at=started_at,
                repair_used=repair_used,
                provider_retries=provider_retries,
            )

        if cap_hit and not any(
            "limit" in lim.lower() or "cap" in lim.lower() for lim in answer.limitations
        ):
            if len(answer.limitations) < 10:
                answer = answer.model_copy(
                    update={
                        "limitations": [
                            *answer.limitations,
                            f"Tool call limit ({settings.ai_max_tool_calls}) was reached.",
                        ]
                    }
                )

        return InvestigateResponse(
            status="ok",
            answer=answer,
            resolved_citations=resolved,
            tool_calls=[
                ToolCallSummary(
                    tool=r.tool,
                    status=r.status,
                    toolCallId=r.tool_call_id,
                    truncated=r.truncated,
                )
                for r in recorded_calls
            ],
            usage=UsageMetrics(input_tokens=total_in, output_tokens=total_out),
            model=provider.model_name,
            prompt_version=PROMPT_VERSION,
            latency_ms=max(0, int((time.monotonic() - started_at) * 1000)),
            repair_used=repair_used,
            provider_retries=provider_retries,
        )

    try:
        return await asyncio.wait_for(_loop(), timeout=settings.ai_turn_timeout_seconds)
    except TimeoutError:
        return _insufficient_response(
            limitations=[
                f"Turn timeout ({settings.ai_turn_timeout_seconds}s) exceeded before completion."
            ],
            recorded_calls=recorded_calls,
            total_in=total_in,
            total_out=total_out,
            model_name=provider.model_name,
            started_at=started_at,
            provider_retries=provider_retries,
        )
    except ApiAccessRevokedError:
        return _insufficient_response(
            limitations=["access was revoked or expired"],
            recorded_calls=recorded_calls,
            total_in=total_in,
            total_out=total_out,
            model_name=provider.model_name,
            started_at=started_at,
            provider_retries=provider_retries,
        )
