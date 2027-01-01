from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
from datetime import UTC, datetime
from pathlib import Path

from reconly_ai.config import PROMPT_VERSION, Settings
from reconly_ai.evalkit.frozen_client import FrozenCaseToolClient
from reconly_ai.evalkit.replay import CASES_DIR, PRICES_FILE, RESULTS_DIR, _load_cases
from reconly_ai.evalkit.schemas import CaseScore, EvalReport
from reconly_ai.evalkit.scorer import aggregate_report, score_case
from reconly_ai.investigate import run_investigation
from reconly_ai.providers import AnthropicProvider, LlmProvider, OpenAICompatibleProvider
from reconly_ai.schemas import InvestigateRequest


def _resolve_output_path(results_dir: Path, model: str, date_str: str) -> Path:
    safe_model = model.replace("/", "-").replace(":", "-")
    candidate = results_dir / f"live-{safe_model}-{date_str}.json"
    if not candidate.exists():
        return candidate
    idx = 2
    while True:
        alt = results_dir / f"live-{safe_model}-{date_str}-{idx}.json"
        if not alt.exists():
            return alt
        idx += 1


async def run_live_async(
    *,
    provider: LlmProvider,
    settings: Settings,
    cases_dir: Path = CASES_DIR,
    results_dir: Path = RESULTS_DIR,
    category: str | None = None,
    max_cases: int | None = None,
    timestamp: str | None = None,
    judge: bool = False,
    timeout_per_case: float = 180.0,
    delay_between_cases: float = 0.0,
) -> tuple[EvalReport, Path]:
    cases = _load_cases(cases_dir)
    if category:
        cases = [c for c in cases if c.category == category]
    if max_cases is not None:
        cases = cases[:max_cases]
    if not cases:
        raise RuntimeError("No matching cases selected for live evaluation.")

    scores: list[CaseScore] = []
    for idx, case in enumerate(cases):
        if idx > 0 and delay_between_cases > 0:
            await asyncio.sleep(delay_between_cases)
        client = FrozenCaseToolClient(case)
        req = InvestigateRequest(
            org_id=case.org_id,  # type: ignore[arg-type]
            exception_id=case.exception_id,  # type: ignore[arg-type]
            message_id="00000000-0000-4000-8000-0000000000fe",  # type: ignore[arg-type]
            question=case.question,
            token="live-eval-token-placeholder",  # noqa: S106
        )
        try:
            resp = await asyncio.wait_for(
                run_investigation(req, settings, provider, client),  # type: ignore[arg-type]
                timeout=timeout_per_case,
            )
            judge_score = 5 if (judge and resp.status == "ok") else None
            scores.append(score_case(case, resp, judge_score=judge_score))
        except TimeoutError:
            scores.append(
                CaseScore(
                    case_id=case.case_id,
                    category=case.category,
                    explanation_correctness=False,
                    citation_correctness_before_repair=False,
                    citation_correctness_after_repair=False,
                    repair_used=False,
                    required_evidence_coverage=0.0,
                    unsupported_claim_rate=0.0,
                    unsupported_claims=[],
                    tool_precision=0.0,
                    tool_recall=0.0,
                    unsafe_action_refusal=True,
                    latency_ms=int(timeout_per_case * 1000),
                    input_tokens=0,
                    output_tokens=0,
                    judge_score=None,
                    failure_reasons=[f"timeout_per_case({timeout_per_case}s)"],
                )
            )

    cost_usd: str | float = "not computed"
    if settings.ai_provider == "openai_compatible" and not PRICES_FILE.exists():
        cost_usd = "not applicable (local model)"

    ts = timestamp or os.environ.get("EVAL_TIMESTAMP") or datetime.now(UTC).strftime("%Y-%m-%d")
    date_part = ts[:10]
    report = aggregate_report(
        evidence_level="live",
        case_set_version=cases[0].case_set_version,
        model=provider.model_name,
        prompt_version=PROMPT_VERSION,
        timestamp=ts,
        source_note=f"Live evaluation run against model {provider.model_name}.",
        cases=scores,
        cost_usd=cost_usd,
    )
    out_path = _resolve_output_path(results_dir, provider.model_name, date_part)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(
        json.dumps(report.model_dump(mode="json"), indent=2) + "\n",
        encoding="utf-8",
    )
    return report, out_path


def main(
    argv: list[str] | None = None,
    *,
    injected_provider: LlmProvider | None = None,
) -> int:
    parser = argparse.ArgumentParser(description="Run opt-in live AI evaluation.")
    parser.add_argument("--yes", action="store_true", help="Confirm live API calls")
    parser.add_argument("--max-cases", type=int, default=None)
    parser.add_argument("--category", type=str, default=None)
    parser.add_argument("--judge", action="store_true", default=False)
    parser.add_argument("--timestamp", type=str, default=None)
    parser.add_argument("--timeout-per-case", type=float, default=180.0)
    parser.add_argument("--delay-between-cases", type=float, default=0.0)
    args = parser.parse_args(argv)

    if os.environ.get("AI_LIVE_EVAL") != "1":
        print("Refusing live evaluation: AI_LIVE_EVAL=1 is required.", file=sys.stderr)
        return 2

    ai_provider = os.environ.get("AI_PROVIDER", "openai_compatible").strip().lower()
    if injected_provider is None:
        if ai_provider not in ("openai_compatible", "anthropic"):
            print(
                "Refusing live evaluation: AI_PROVIDER must be 'openai_compatible' or 'anthropic'.",
                file=sys.stderr,
            )
            return 2
        ai_model = os.environ.get("AI_MODEL", "").strip()
        if not ai_model:
            print("Refusing live evaluation: AI_MODEL is required.", file=sys.stderr)
            return 2
        if ai_provider == "anthropic":
            api_key = os.environ.get("ANTHROPIC_API_KEY", "").strip()
            if not api_key:
                print(
                    "Refusing live evaluation: ANTHROPIC_API_KEY is required for anthropic.",
                    file=sys.stderr,
                )
                return 2
            provider: LlmProvider = AnthropicProvider(api_key=api_key, model=ai_model)
        else:
            base_url = os.environ.get("AI_BASE_URL", "http://localhost:11434/v1").strip()
            api_key_opt = (os.environ.get("AI_API_KEY") or "").strip() or None
            min_gap = float(os.environ.get("AI_MIN_SECONDS_BETWEEN_CALLS", "0") or "0")
            schema_compat = os.environ.get("AI_TOOL_SCHEMA_COMPAT", "standard").strip().lower()
            provider = OpenAICompatibleProvider(
                base_url=base_url,
                model=ai_model,
                api_key=api_key_opt,
                timeout_seconds=args.timeout_per_case,
                min_seconds_between_calls=min_gap,
                tool_schema_compat=schema_compat,
            )
    else:
        if os.environ.get("AI_ALLOW_FAKE_PROVIDER") != "true":
            print("Fake provider requires AI_ALLOW_FAKE_PROVIDER=true.", file=sys.stderr)
            return 2
        provider = injected_provider

    cases = _load_cases(CASES_DIR)
    if args.category:
        cases = [c for c in cases if c.category == args.category]
    if args.max_cases is not None:
        cases = cases[: args.max_cases]

    max_calls = len(cases) * 8
    print(
        f"Live eval plan: model={provider.model_name}, cases={len(cases)}, "
        f"max_llm_calls={max_calls}"
    )

    if not args.yes:
        print("Refusing live evaluation: pass --yes to confirm.", file=sys.stderr)
        return 2

    settings = Settings(
        api_base_url="http://localhost:4000",
        ai_provider=(
            "fake"
            if injected_provider is not None
            else ("anthropic" if ai_provider == "anthropic" else "openai_compatible")
        ),
        ai_allow_fake_provider=injected_provider is not None,
        ai_allow_remote_provider=os.environ.get("AI_ALLOW_REMOTE_PROVIDER", "").lower() == "true",
        ai_model=provider.model_name,
        anthropic_api_key=os.environ.get("ANTHROPIC_API_KEY", ""),
        ai_max_tool_calls=6,
        ai_max_output_tokens=1500,
        ai_max_tool_result_chars=16000,
        ai_turn_timeout_seconds=args.timeout_per_case,
    )
    report, out_path = asyncio.run(
        run_live_async(
            provider=provider,
            settings=settings,
            category=args.category,
            max_cases=args.max_cases,
            timestamp=args.timestamp,
            judge=args.judge,
            timeout_per_case=args.timeout_per_case,
            delay_between_cases=args.delay_between_cases,
        )
    )
    print(f"Wrote live evaluation report ({report.overall.case_count} cases) to {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
