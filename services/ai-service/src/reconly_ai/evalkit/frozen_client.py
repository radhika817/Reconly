from __future__ import annotations

import copy
from typing import Any

from reconly_ai.evalkit.schemas import EvalCase
from reconly_ai.schemas import ToolCallRecord
from reconly_ai.tools import TOOL_ARG_MODELS


class FrozenCaseToolClient:
    """In-memory ApiToolClient replacement backed by a frozen EvalCase."""

    def __init__(self, case: EvalCase) -> None:
        self._case = case
        self._seq = 0

    async def call_tool(
        self,
        org_id: str,
        token: str,
        tool_name: str,
        raw_args: dict[str, Any],
    ) -> tuple[ToolCallRecord, dict[str, Any]]:
        _ = (org_id, token)
        arg_model = TOOL_ARG_MODELS.get(tool_name)
        if arg_model is None:
            return (
                ToolCallRecord(tool=tool_name, args={}, status="error"),
                {"error": "unknown_tool", "message": f"Unknown tool: {tool_name}"},
            )

        try:
            validated = arg_model.model_validate(raw_args)
        except Exception:
            return (
                ToolCallRecord(tool=tool_name, args={}, status="error"),
                {"error": "invalid_arguments", "message": "Tool arguments failed validation"},
            )

        envelope = copy.deepcopy(self._case.tool_results.get(tool_name))
        if not isinstance(envelope, dict):
            return (
                ToolCallRecord(
                    tool=tool_name,
                    args=validated.model_dump(mode="json"),
                    status="error",
                ),
                {"error": "not_found", "message": f"No frozen result for {tool_name}"},
            )

        self._seq += 1
        tool_call_id = f"00000000-0000-4000-8000-{self._seq:012d}"
        envelope["toolCallId"] = tool_call_id
        truncated = bool(envelope.get("truncated", False))
        return (
            ToolCallRecord(
                tool_call_id=tool_call_id,
                tool=tool_name,
                args=validated.model_dump(mode="json", exclude_none=True),
                status="ok",
                truncated=truncated,
                envelope=envelope,
            ),
            envelope,
        )
