from __future__ import annotations

import json
import random
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from reconly_ai.citation import resolve_path, validate_and_resolve_citations
from reconly_ai.config import ConfigError, load_settings
from reconly_ai.sanitize import format_tool_result_for_model, strip_control_chars
from reconly_ai.schemas import StructuredAnswer, ToolCallRecord
from reconly_ai.tools import TOOL_DEFINITIONS


def test_startup_config_validation() -> None:
    # anthropic without AI_MODEL -> error
    with pytest.raises(ConfigError, match="AI_MODEL"):
        load_settings(
            {
                "API_BASE_URL": "http://localhost:4000",
                "AI_PROVIDER": "anthropic",
                "ANTHROPIC_API_KEY": "sk-test-placeholder",
            }
        )

    # anthropic without ANTHROPIC_API_KEY -> error
    with pytest.raises(ConfigError, match="ANTHROPIC_API_KEY"):
        load_settings(
            {
                "API_BASE_URL": "http://localhost:4000",
                "AI_PROVIDER": "anthropic",
                "AI_MODEL": "claude-sonnet-4-20250514",
            }
        )

    # fake without AI_ALLOW_FAKE_PROVIDER=true -> error
    with pytest.raises(ConfigError, match="AI_ALLOW_FAKE_PROVIDER"):
        load_settings(
            {
                "API_BASE_URL": "http://localhost:4000",
                "AI_PROVIDER": "fake",
            }
        )

    # demo without AI_ALLOW_FAKE_PROVIDER=true -> error
    with pytest.raises(ConfigError, match="AI_ALLOW_FAKE_PROVIDER"):
        load_settings(
            {
                "API_BASE_URL": "http://localhost:4000",
                "AI_PROVIDER": "demo",
            }
        )

    # valid fake config
    cfg = load_settings(
        {
            "API_BASE_URL": "http://localhost:4000",
            "AI_PROVIDER": "fake",
            "AI_ALLOW_FAKE_PROVIDER": "true",
        }
    )
    assert cfg.ai_provider == "fake"
    assert cfg.ai_max_tool_calls == 8
    assert cfg.ai_turn_timeout_seconds == 30.0
    assert cfg.ai_max_output_tokens == 2000
    assert cfg.ai_max_tool_result_chars == 20000


def test_tool_schemas_match_exported_snapshot() -> None:
    repo_root = Path(__file__).resolve().parents[3]
    snapshot_path = repo_root / "tests" / "fixtures" / "ai-tool-schemas.json"
    snapshot = json.loads(snapshot_path.read_text(encoding="utf-8"))

    by_name = {t["name"]: t["input_schema"] for t in TOOL_DEFINITIONS}
    assert list(by_name.keys()) == snapshot["toolNames"]

    for name, expected in snapshot["tools"].items():
        actual = by_name[name]
        assert actual["additionalProperties"] is False
        assert sorted(actual["required"]) == sorted(expected["required"])
        assert sorted(actual["properties"].keys()) == sorted(expected["properties"].keys())
        for prop, prop_spec in expected["properties"].items():
            assert actual["properties"][prop]["type"] == prop_spec["type"]
            if "maximum" in prop_spec:
                assert actual["properties"][prop]["maximum"] == prop_spec["maximum"]
            if "enum" in prop_spec:
                assert actual["properties"][prop]["enum"] == prop_spec["enum"]


def test_citation_resolver_determinism_and_edge_cases() -> None:
    root = {
        "data": {
            "amounts": {"diffMinor": "-236"},
            "transactions": [
                {"id": "tx-1", "amountMinor": "10000"},
                {"id": "tx-2", "amountMinor": "9764"},
            ],
            "nullable": None,
        }
    }

    assert resolve_path(root, "data.amounts.diffMinor") == (True, "-236")
    assert resolve_path(root, "data.transactions[1].amountMinor") == (True, "9764")
    assert resolve_path(root, "data.transactions[2].amountMinor") == (False, None)
    assert resolve_path(root, "data.nullable") == (False, None)
    assert resolve_path(root, "data.amounts[0]") == (False, None)
    assert resolve_path(root, "") == (False, None)
    assert resolve_path(root, ".data") == (False, None)
    assert resolve_path(root, "data.missing") == (False, None)


def test_property_style_resolver_sanitizer_and_schema_limits() -> None:
    rng = random.Random(42)  # noqa: S311

    # Random deep nested structures & dotted paths
    for _ in range(30):
        depth = rng.randint(2, 6)
        leaf = f"val-{rng.randint(1, 9999)}"
        node: Any = {"items": [leaf]}
        path_parts = ["items[0]"]
        for d in range(depth):
            key = f"k{d}"
            node = {key: node}
            path_parts.insert(0, key)
        path_str = ".".join(path_parts)
        assert resolve_path(node, path_str) == (True, leaf)
        assert resolve_path(node, path_str + ".nope") == (False, None)

    # Huge strings & control chars in sanitizer
    dirty = "abc\u0000\u001b\u202e" + ("Z" * 25000)
    assert "\u0000" not in strip_control_chars(dirty)
    assert "\u001b" not in strip_control_chars(dirty)
    assert "\u202e" not in strip_control_chars(dirty)

    block, truncated = format_tool_result_for_model("tc-1", {"text": dirty}, max_chars=500)
    assert truncated is True
    assert "...[TRUNCATED]" in block
    assert "\u202e" not in block

    # Schema limits & supporting_findings bounds
    with pytest.raises(ValidationError):
        StructuredAnswer(
            summary="ok",
            findings=[],
            possible_causes=[
                {"cause": "bad index", "likelihood": "low", "supporting_findings": [0]}  # type: ignore[list-item]
            ],
        )

    with pytest.raises(ValidationError):
        StructuredAnswer(summary="x" * 1001)

    rec = ToolCallRecord(
        tool_call_id="tc-1",
        tool="get_exception_details",
        status="ok",
        envelope={"data": {"outcome": "MISSING_IN_BANK"}},
    )
    ans = StructuredAnswer(
        summary="Missing in bank",
        findings=[
            {  # type: ignore[list-item]
                "claim": "Outcome is MISSING_IN_BANK",
                "evidence": [{"tool_call_id": "tc-1", "field": "data.outcome"}],
            }
        ],
    )
    resolved, errs = validate_and_resolve_citations(ans, [rec])
    assert errs == []
    assert len(resolved) == 1
    assert resolved[0].value == "MISSING_IN_BANK"
