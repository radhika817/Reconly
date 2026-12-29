from __future__ import annotations

import re
from typing import Any

from reconly_ai.schemas import ResolvedCitation, StructuredAnswer, ToolCallRecord

_SEGMENT_RE = re.compile(r"^([A-Za-z0-9_]+)(?:\[(\d+)\])?$")


class CitationError(ValueError):
    """Raised when one or more citations fail validation."""


def resolve_path(root: Any, dotted_path: str) -> tuple[bool, Any]:
    """Deterministically resolve a dotted path with optional [index] suffixes."""
    if not dotted_path or dotted_path.startswith(".") or dotted_path.endswith("."):
        return False, None

    current: Any = root
    for part in dotted_path.split("."):
        match = _SEGMENT_RE.match(part)
        if not match:
            return False, None
        key = match.group(1)
        idx_str = match.group(2)

        if not isinstance(current, dict) or key not in current:
            return False, None
        current = current[key]

        if idx_str is not None:
            idx = int(idx_str)
            if not isinstance(current, list) or idx < 0 or idx >= len(current):
                return False, None
            current = current[idx]

    if current is None:
        return False, None
    return True, current


def validate_and_resolve_citations(
    answer: StructuredAnswer,
    recorded_calls: list[ToolCallRecord],
) -> tuple[list[ResolvedCitation], list[str]]:
    """
    Validate all findings' evidence against recorded tool calls in this turn.
    Returns (resolved_citations, validation_errors).
    """
    by_id: dict[str, dict[str, Any]] = {}
    for rec in recorded_calls:
        if rec.status == "ok" and rec.tool_call_id and rec.envelope is not None:
            by_id[rec.tool_call_id] = rec.envelope

    resolved: list[ResolvedCitation] = []
    errors: list[str] = []

    for finding_idx, finding in enumerate(answer.findings):
        if len(finding.evidence) == 0:
            errors.append(f"Finding {finding_idx} has no evidence items")
            continue

        for ev_idx, ev in enumerate(finding.evidence):
            envelope = by_id.get(ev.tool_call_id)
            if envelope is None:
                errors.append(
                    f"Finding {finding_idx} evidence {ev_idx} cites unknown or failed "
                    f"tool_call_id '{ev.tool_call_id}'"
                )
                continue

            found, val = resolve_path(envelope, ev.field)
            if not found:
                errors.append(
                    f"Finding {finding_idx} evidence {ev_idx} field '{ev.field}' "
                    f"does not resolve in tool_call_id '{ev.tool_call_id}'"
                )
                continue

            resolved.append(
                ResolvedCitation(
                    finding_index=finding_idx,
                    tool_call_id=ev.tool_call_id,
                    field=ev.field,
                    value=val,
                )
            )

    return resolved, errors
