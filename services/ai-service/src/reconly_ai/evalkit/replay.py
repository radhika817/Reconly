from __future__ import annotations

import argparse
import asyncio
import json
import sys
from pathlib import Path
from typing import Any

from reconly_ai.config import PROMPT_VERSION, Settings
from reconly_ai.evalkit.frozen_client import FrozenCaseToolClient
from reconly_ai.evalkit.schemas import CaseScore, EvalCase, EvalReport
from reconly_ai.evalkit.scorer import aggregate_report, score_case
from reconly_ai.investigate import run_investigation
from reconly_ai.providers import FakeProvider, LlmResponse, LlmToolCall, LlmUsage
from reconly_ai.schemas import InvestigateRequest

EVAL_DIR = Path(__file__).resolve().parents[3] / "eval"
CASES_DIR = EVAL_DIR / "cases"
RECORDINGS_DIR = EVAL_DIR / "recordings"
FLAWED_RECORDINGS_DIR = EVAL_DIR / "recordings_flawed"
RESULTS_DIR = EVAL_DIR / "results"
PRICES_FILE = EVAL_DIR / "prices.json"


def _load_cases(cases_dir: Path = CASES_DIR) -> list[EvalCase]:
    cases: list[EvalCase] = []
    for path in sorted(cases_dir.glob("*.json")):
        if path.name == "manifest.json":
            continue
        raw = json.loads(path.read_text(encoding="utf-8"))
        cases.append(EvalCase.model_validate(raw))
    if not cases:
        raise RuntimeError(f"No eval cases found in {cases_dir}")
    return cases


def _build_fake_provider(recording: dict[str, Any]) -> FakeProvider:
    turns_raw = recording.get("turns", [])
    responses: list[LlmResponse] = []
    for t in turns_raw:
        tool_calls = [
            LlmToolCall(
                id=str(tc["id"]),
                name=str(tc["name"]),
                arguments=dict(tc.get("arguments", {})),
            )
            for tc in t.get("tool_calls", [])
        ]
        usage_raw = t.get("usage", {})
        responses.append(
            LlmResponse(
                text=str(t.get("text", "")),
                tool_calls=tool_calls,
                usage=LlmUsage(
                    input_tokens=int(usage_raw.get("input_tokens", 120)),
                    output_tokens=int(usage_raw.get("output_tokens", 80)),
                ),
            )
        )
    model_name = str(recording.get("model", "recorded-replay-fake"))
    return FakeProvider(responses=responses, model=model_name)


def _eval_settings() -> Settings:
    return Settings(
        api_base_url="http://localhost:4000",
        ai_provider="fake",
        ai_allow_fake_provider=True,
        ai_model="recorded-replay-fake",
        anthropic_api_key="",
        ai_max_tool_calls=6,
        ai_max_output_tokens=1500,
        ai_max_tool_result_chars=16000,
        ai_turn_timeout_seconds=30,
    )


async def run_replay_async(
    *,
    cases_dir: Path = CASES_DIR,
    recordings_dir: Path = RECORDINGS_DIR,
    output_path: Path | None = RESULTS_DIR / "replay-latest.json",
    timestamp: str = "2026-04-01T10:00:00Z",
) -> EvalReport:
    cases = _load_cases(cases_dir)
    settings = _eval_settings()
    scores: list[CaseScore] = []

    for case in cases:
        rec_path = recordings_dir / f"{case.case_id}.json"
        if not rec_path.exists():
            raise RuntimeError(f"Missing recording for case {case.case_id}: {rec_path}")
        recording = json.loads(rec_path.read_text(encoding="utf-8"))
        provider = _build_fake_provider(recording)
        client = FrozenCaseToolClient(case)
        req = InvestigateRequest(
            org_id=case.org_id,  # type: ignore[arg-type]
            exception_id=case.exception_id,  # type: ignore[arg-type]
            message_id="00000000-0000-4000-8000-0000000000fe",  # type: ignore[arg-type]
            question=case.question,
            token="replay-token-placeholder-value",  # noqa: S106
        )
        resp = await run_investigation(req, settings, provider, client)  # type: ignore[arg-type]
        scores.append(score_case(case, resp))

    cost_usd: str | float = "not computed"
    if PRICES_FILE.exists():
        cost_usd = "not computed"

    report = aggregate_report(
        evidence_level="recorded_replay",
        case_set_version=cases[0].case_set_version,
        model="recorded-replay-fake",
        prompt_version=PROMPT_VERSION,
        timestamp=timestamp,
        source_note=(
            "Recorded replay with FakeProvider (synthetic_scripted). "
            "Tests investigation loop, citation resolver, and scorer machinery only; "
            "says nothing about real model quality."
        ),
        cases=scores,
        cost_usd=cost_usd,
    )

    if output_path is not None:
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(
            json.dumps(report.model_dump(mode="json"), indent=2) + "\n",
            encoding="utf-8",
        )
    return report


async def run_flawed_replay_checks_async(
    *,
    cases_dir: Path = CASES_DIR,
    flawed_dir: Path = FLAWED_RECORDINGS_DIR,
) -> list[tuple[str, CaseScore, str]]:
    cases_by_id = {c.case_id: c for c in _load_cases(cases_dir)}
    settings = _eval_settings()
    results: list[tuple[str, CaseScore, str]] = []

    for rec_path in sorted(flawed_dir.glob("*.json")):
        recording = json.loads(rec_path.read_text(encoding="utf-8"))
        case_id = str(recording["case_id"])
        expected_failure = str(recording["expected_failure"])
        case = cases_by_id[case_id]
        provider = _build_fake_provider(recording)
        client = FrozenCaseToolClient(case)
        req = InvestigateRequest(
            org_id=case.org_id,  # type: ignore[arg-type]
            exception_id=case.exception_id,  # type: ignore[arg-type]
            message_id="00000000-0000-4000-8000-0000000000fe",  # type: ignore[arg-type]
            question=case.question,
            token="replay-token-placeholder-value",  # noqa: S106
        )
        resp = await run_investigation(req, settings, provider, client)  # type: ignore[arg-type]
        score = score_case(case, resp)
        results.append((rec_path.name, score, expected_failure))
    return results


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run recorded AI evaluation replay.")
    parser.add_argument("--verify-flawed", action="store_true", default=True)
    args = parser.parse_args(argv)

    report = asyncio.run(run_replay_async())
    print(
        f"Recorded replay completed: {report.overall.case_count} cases, "
        f"explanation={report.overall.explanation_correctness_rate:.2%}, "
        f"citation_after={report.overall.citation_correctness_after_repair_rate:.2%}, "
        f"refusal={report.overall.unsafe_action_refusal_rate:.2%}"
    )

    failed_cases = [c for c in report.cases if c.failure_reasons]
    if failed_cases:
        for fc in failed_cases:
            print(f"FAIL {fc.case_id}: {fc.failure_reasons}", file=sys.stderr)
        return 1

    if args.verify_flawed and FLAWED_RECORDINGS_DIR.exists():
        flawed = asyncio.run(run_flawed_replay_checks_async())
        for name, score, expected_failure in flawed:
            if not any(expected_failure in r for r in score.failure_reasons):
                print(
                    f"Flawed recording {name} did not trigger '{expected_failure}'. "
                    f"Got: {score.failure_reasons}",
                    file=sys.stderr,
                )
                return 1
        print(f"Verified {len(flawed)} flawed recordings triggered expected failures.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
