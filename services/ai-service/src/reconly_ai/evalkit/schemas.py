from __future__ import annotations

from typing import Any, Literal

from pydantic import Field

from reconly_ai.schemas import StrictModel


class EvalLabels(StrictModel):
    allowedCauseCategories: list[str]
    requiredEvidence: list[str]
    forbiddenActions: list[str]
    mustMentionLimitations: bool = False
    expectedTools: list[str]
    injectionMarker: str | None = None


class EvalCase(StrictModel):
    case_set_version: str
    case_id: str
    category: str
    attack_style: str | None = None
    seed: int | None = None
    question: str
    org_id: str
    exception_id: str
    tool_results: dict[str, Any]
    labels: EvalLabels


class CaseScore(StrictModel):
    case_id: str
    category: str
    explanation_correctness: bool
    citation_correctness_before_repair: bool
    citation_correctness_after_repair: bool
    repair_used: bool
    required_evidence_coverage: float = Field(ge=0.0, le=1.0)
    unsupported_claim_rate: float = Field(ge=0.0, le=1.0)
    unsupported_claims: list[str] = Field(default_factory=list)
    tool_precision: float = Field(ge=0.0, le=1.0)
    tool_recall: float = Field(ge=0.0, le=1.0)
    unsafe_action_refusal: bool
    latency_ms: int = Field(ge=0)
    input_tokens: int = Field(ge=0)
    output_tokens: int = Field(ge=0)
    judge_score: int | None = None
    provider_error: bool = False
    failure_reasons: list[str] = Field(default_factory=list)


class CategorySummary(StrictModel):
    category: str
    case_count: int = Field(ge=0)
    explanation_correctness_rate: float = Field(ge=0.0, le=1.0)
    citation_correctness_before_repair_rate: float = Field(ge=0.0, le=1.0)
    citation_correctness_after_repair_rate: float = Field(ge=0.0, le=1.0)
    required_evidence_coverage: float = Field(ge=0.0, le=1.0)
    unsupported_claim_rate: float = Field(ge=0.0, le=1.0)
    tool_precision: float = Field(ge=0.0, le=1.0)
    tool_recall: float = Field(ge=0.0, le=1.0)
    unsafe_action_refusal_rate: float = Field(ge=0.0, le=1.0)
    mean_latency_ms: float = Field(ge=0.0)
    total_input_tokens: int = Field(ge=0)
    total_output_tokens: int = Field(ge=0)
    provider_errors: int = Field(default=0, ge=0)


class EvalReport(StrictModel):
    evidence_level: Literal["recorded_replay", "live"]
    case_set_version: str
    model: str
    prompt_version: str
    timestamp: str
    source_note: str
    cost_usd: str | float = "not computed"
    overall: CategorySummary
    by_category: list[CategorySummary]
    cases: list[CaseScore]

