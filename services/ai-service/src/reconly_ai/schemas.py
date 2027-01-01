from __future__ import annotations

from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class InvestigateRequest(StrictModel):
    exception_id: UUID
    org_id: UUID
    message_id: UUID
    token: str = Field(min_length=10, max_length=4096)
    question: str = Field(min_length=1, max_length=4000)
    locale: str | None = Field(default=None, max_length=32)


class ToolCallRecord(StrictModel):
    tool_call_id: str | None = None
    tool: str
    args: dict[str, Any] = Field(default_factory=dict)
    status: Literal["ok", "error", "denied"]
    truncated: bool = False
    envelope: dict[str, Any] | None = None


class ToolCallSummary(StrictModel):
    tool: str
    status: Literal["ok", "error", "denied"]
    toolCallId: str | None = None
    truncated: bool = False


class Evidence(StrictModel):
    tool_call_id: str = Field(min_length=1, max_length=128)
    field: str = Field(min_length=1, max_length=300)


class Finding(StrictModel):
    claim: str = Field(min_length=1, max_length=500)
    evidence: list[Evidence] = Field(min_length=1, max_length=10)


class PossibleCause(StrictModel):
    cause: str = Field(min_length=1, max_length=500)
    likelihood: Literal["low", "medium", "high"]
    supporting_findings: list[int] = Field(default_factory=list, max_length=10)


class StructuredAnswer(StrictModel):
    summary: str = Field(min_length=1, max_length=1000)
    findings: list[Finding] = Field(default_factory=list, max_length=10)
    possible_causes: list[PossibleCause] = Field(default_factory=list, max_length=10)
    next_steps: list[str] = Field(default_factory=list, max_length=10)
    draft_note: str = Field(default="", max_length=3000)
    limitations: list[str] = Field(default_factory=list, max_length=10)

    @model_validator(mode="after")
    def validate_field_limits_and_indexes(self) -> StructuredAnswer:
        for step in self.next_steps:
            if len(step) > 300:
                raise ValueError("Each next_steps item must be <= 300 characters")
        for lim in self.limitations:
            if len(lim) > 300:
                raise ValueError("Each limitations item must be <= 300 characters")
        n_findings = len(self.findings)
        for pc in self.possible_causes:
            for idx in pc.supporting_findings:
                if idx < 0 or idx >= n_findings:
                    raise ValueError(
                        f"supporting_findings index {idx} out of range for {n_findings} findings"
                    )
        return self


class ResolvedCitation(StrictModel):
    finding_index: int = Field(ge=0)
    tool_call_id: str
    field: str
    value: Any


class UsageMetrics(StrictModel):
    input_tokens: int = Field(ge=0)
    output_tokens: int = Field(ge=0)


class InvestigateResponse(StrictModel):
    status: Literal["ok", "insufficient_evidence"]
    answer: StructuredAnswer
    resolved_citations: list[ResolvedCitation] = Field(default_factory=list)
    tool_calls: list[ToolCallSummary] = Field(default_factory=list)
    usage: UsageMetrics
    model: str
    prompt_version: str
    latency_ms: int = Field(ge=0)
    repair_used: bool = False
    provider_retries: int = Field(default=0, ge=0)
