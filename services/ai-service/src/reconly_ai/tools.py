from __future__ import annotations

from typing import Any, Literal
from uuid import UUID

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from reconly_ai.schemas import ToolCallRecord


class StrictArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ExceptionIdArgs(StrictArgs):
    exception_id: UUID


class RunIdArgs(StrictArgs):
    run_id: UUID


class BatchIdArgs(StrictArgs):
    batch_id: UUID


class SearchTransactionsArgs(StrictArgs):
    reference: str | None = Field(default=None, min_length=1, max_length=300)
    amountMinorFrom: str | None = Field(default=None, pattern=r"^(0|[1-9]\d{0,18})$")
    amountMinorTo: str | None = Field(default=None, pattern=r"^(0|[1-9]\d{0,18})$")
    valueDateFrom: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    valueDateTo: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    sourceKind: Literal["gateway", "bank"] | None = None
    kind: (
        Literal[
            "payment",
            "refund",
            "chargeback",
            "settlement",
            "bank_credit",
            "bank_debit",
        ]
        | None
    ) = None
    direction: Literal["credit", "debit"] | None = None
    currency: str | None = Field(default=None, pattern=r"^[A-Z]{3}$")
    limit: int | None = Field(default=None, ge=1, le=50)


TOOL_ARG_MODELS: dict[str, type[StrictArgs]] = {
    "get_exception_details": ExceptionIdArgs,
    "get_related_transactions": ExceptionIdArgs,
    "get_matching_rule_explanation": ExceptionIdArgs,
    "get_reconciliation_run_summary": RunIdArgs,
    "search_transactions": SearchTransactionsArgs,
    "get_source_import_summary": BatchIdArgs,
}


TOOL_DEFINITIONS: list[dict[str, Any]] = [
    {
        "name": "get_exception_details",
        "description": (
            "Get outcome, severity, status, amounts, age, and history/decision summaries."
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "exception_id": {"type": "string", "format": "uuid"},
            },
            "required": ["exception_id"],
            "additionalProperties": False,
        },
    },
    {
        "name": "get_related_transactions",
        "description": "Get normalized member and candidate transactions (up to 50).",
        "input_schema": {
            "type": "object",
            "properties": {
                "exception_id": {"type": "string", "format": "uuid"},
            },
            "required": ["exception_id"],
            "additionalProperties": False,
        },
    },
    {
        "name": "get_matching_rule_explanation",
        "description": (
            "Get stored matching rule explanation, rule config, evidence, and candidate scores."
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "exception_id": {"type": "string", "format": "uuid"},
            },
            "required": ["exception_id"],
            "additionalProperties": False,
        },
    },
    {
        "name": "get_reconciliation_run_summary",
        "description": "Get outcome counts, rule set version, scope, and engine version for a run.",
        "input_schema": {
            "type": "object",
            "properties": {
                "run_id": {"type": "string", "format": "uuid"},
            },
            "required": ["run_id"],
            "additionalProperties": False,
        },
    },
    {
        "name": "search_transactions",
        "description": "Search normalized transactions using fixed filters (max 50 rows).",
        "input_schema": {
            "type": "object",
            "properties": {
                "reference": {"type": "string", "maxLength": 300},
                "amountMinorFrom": {"type": "string", "pattern": r"^(0|[1-9]\d{0,18})$"},
                "amountMinorTo": {"type": "string", "pattern": r"^(0|[1-9]\d{0,18})$"},
                "valueDateFrom": {"type": "string", "format": "date"},
                "valueDateTo": {"type": "string", "format": "date"},
                "sourceKind": {"type": "string", "enum": ["gateway", "bank"]},
                "kind": {
                    "type": "string",
                    "enum": [
                        "payment",
                        "refund",
                        "chargeback",
                        "settlement",
                        "bank_credit",
                        "bank_debit",
                    ],
                },
                "direction": {"type": "string", "enum": ["credit", "debit"]},
                "currency": {"type": "string", "pattern": r"^[A-Z]{3}$"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 50},
            },
            "required": [],
            "additionalProperties": False,
        },
    },
    {
        "name": "get_source_import_summary",
        "description": "Get row counts, error counts, and validation issue counts for a batch.",
        "input_schema": {
            "type": "object",
            "properties": {
                "batch_id": {"type": "string", "format": "uuid"},
            },
            "required": ["batch_id"],
            "additionalProperties": False,
        },
    },
]


class ApiAccessRevokedError(Exception):
    """Raised when the Reconly API returns 401 or 403 for the scoped token."""


class ApiToolClient:
    def __init__(
        self,
        base_url: str,
        transport: httpx.AsyncBaseTransport | None = None,
        timeout_seconds: float = 10.0,
    ) -> None:
        self._base_url = base_url.rstrip("/")
        self._client = httpx.AsyncClient(
            base_url=self._base_url,
            follow_redirects=False,
            timeout=httpx.Timeout(timeout_seconds),
            transport=transport,
        )

    async def __aenter__(self) -> ApiToolClient:
        return self

    async def __aexit__(self, *args: object) -> None:
        await self._client.aclose()

    async def call_tool(
        self,
        org_id: str,
        token: str,
        tool_name: str,
        raw_args: dict[str, Any],
    ) -> tuple[ToolCallRecord, dict[str, Any]]:
        arg_model = TOOL_ARG_MODELS.get(tool_name)
        if arg_model is None:
            return (
                ToolCallRecord(
                    tool=tool_name,
                    args={},
                    status="error",
                ),
                {"error": "unknown_tool", "message": f"Unknown tool: {tool_name}"},
            )

        try:
            validated = arg_model.model_validate(raw_args)
        except ValidationError:
            return (
                ToolCallRecord(
                    tool=tool_name,
                    args={},
                    status="error",
                ),
                {
                    "error": "invalid_arguments",
                    "message": "Tool arguments failed schema validation",
                },
            )

        args_dict = validated.model_dump(mode="json", exclude_none=True)

        path, params = self._build_request(org_id, tool_name, args_dict)
        if not path.startswith(f"/api/v1/orgs/{org_id}/ai-tools/"):
            raise ValueError("Refusing non-ai-tools API path")

        try:
            resp = await self._client.get(
                path,
                params=params,
                headers={"Authorization": f"Bearer {token}"},
            )
        except httpx.HTTPError:
            return (
                ToolCallRecord(tool=tool_name, args=args_dict, status="error"),
                {"error": "network_error", "message": "Failed to reach Reconly API"},
            )

        # Ensure no cross-host request occurred
        if str(resp.request.url).startswith(self._base_url) is False:
            raise ValueError("API client attempted request outside API_BASE_URL")

        if resp.status_code in (401, 403):
            raise ApiAccessRevokedError(f"API returned {resp.status_code}")

        if resp.status_code != 200:
            code = "api_error"
            try:
                body = resp.json()
                if isinstance(body, dict) and isinstance(body.get("code"), str):
                    code = body["code"]
            except ValueError:
                code = "api_error"
            return (
                ToolCallRecord(tool=tool_name, args=args_dict, status="error"),
                {"error": code, "status": resp.status_code},
            )

        envelope = resp.json()
        if not isinstance(envelope, dict):
            return (
                ToolCallRecord(tool=tool_name, args=args_dict, status="error"),
                {"error": "invalid_response", "message": "API returned non-object envelope"},
            )

        tool_call_id = (
            str(envelope.get("toolCallId")) if envelope.get("toolCallId") is not None else None
        )
        truncated = bool(envelope.get("truncated", False))
        return (
            ToolCallRecord(
                tool_call_id=tool_call_id,
                tool=tool_name,
                args=args_dict,
                status="ok",
                truncated=truncated,
                envelope=envelope,
            ),
            envelope,
        )

    @staticmethod
    def _build_request(
        org_id: str,
        tool_name: str,
        args: dict[str, Any],
    ) -> tuple[str, dict[str, str] | None]:
        prefix = f"/api/v1/orgs/{org_id}/ai-tools"
        if tool_name == "get_exception_details":
            return f"{prefix}/exceptions/{args['exception_id']}", None
        if tool_name == "get_related_transactions":
            return f"{prefix}/exceptions/{args['exception_id']}/transactions", None
        if tool_name == "get_matching_rule_explanation":
            return f"{prefix}/exceptions/{args['exception_id']}/rule-explanation", None
        if tool_name == "get_reconciliation_run_summary":
            return f"{prefix}/runs/{args['run_id']}/summary", None
        if tool_name == "get_source_import_summary":
            return f"{prefix}/imports/{args['batch_id']}/summary", None
        if tool_name == "search_transactions":
            params = {k: str(v) for k, v in args.items()}
            return f"{prefix}/transactions/search", params
        raise ValueError(f"Unsupported tool: {tool_name}")
