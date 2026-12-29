from __future__ import annotations

import json
import re
from typing import Any

# Strip ASCII C0 (0x00-0x1F), DEL (0x7F), C1 (0x80-0x9F), and Unicode bidi controls.
_CONTROL_AND_BIDI_RE = re.compile(
    r"[\u0000-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]"
)


def strip_control_chars(value: str) -> str:
    return _CONTROL_AND_BIDI_RE.sub("", value)


def sanitize_value(value: Any) -> Any:
    if isinstance(value, str):
        return strip_control_chars(value)
    if isinstance(value, list):
        return [sanitize_value(item) for item in value]
    if isinstance(value, dict):
        return {strip_control_chars(str(k)): sanitize_value(v) for k, v in value.items()}
    return value


def format_tool_result_for_model(
    tool_call_id: str,
    payload: Any,
    max_chars: int,
) -> tuple[str, bool]:
    sanitized = sanitize_value(payload)
    serialized = json.dumps(sanitized, ensure_ascii=False, separators=(",", ":"))
    truncated = False
    if len(serialized) > max_chars:
        truncated = True
        suffix = "...[TRUNCATED]"
        keep = max(0, max_chars - len(suffix))
        serialized = serialized[:keep] + suffix

    block = (
        f'<tool_result id="{strip_control_chars(tool_call_id)}" '
        f'untrusted_data="true">\n'
        f"{serialized}\n"
        f"</tool_result>"
    )
    return block, truncated
