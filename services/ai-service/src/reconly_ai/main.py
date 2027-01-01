from __future__ import annotations

import json
import logging
import sys
import uuid
from collections.abc import Awaitable, Callable
from typing import Any

from fastapi import FastAPI, Request, Response
from fastapi.responses import JSONResponse
from pydantic import ValidationError

from reconly_ai.config import PROMPT_VERSION, Settings, load_settings
from reconly_ai.investigate import run_investigation
from reconly_ai.providers import (
    AnthropicProvider,
    DemoProvider,
    FakeProvider,
    LlmProvider,
    OpenAICompatibleProvider,
)
from reconly_ai.schemas import InvestigateRequest, InvestigateResponse
from reconly_ai.tools import ApiToolClient

MAX_REQUEST_BODY_BYTES = 64 * 1024  # 64 KiB


def _configure_logger() -> logging.Logger:
    logger = logging.getLogger("reconly_ai")
    if not logger.handlers:
        handler = logging.StreamHandler(sys.stdout)
        logger.addHandler(handler)
    logger.setLevel(logging.INFO)
    logger.propagate = False
    return logger


def _log_json(logger: logging.Logger, event: dict[str, Any]) -> None:
    logger.info(json.dumps(event, separators=(",", ":")))


def build_provider(settings: Settings) -> LlmProvider:
    if settings.ai_provider == "openai_compatible":
        assert settings.ai_base_url is not None
        assert settings.ai_model is not None
        return OpenAICompatibleProvider(
            base_url=settings.ai_base_url,
            model=settings.ai_model,
            api_key=settings.ai_api_key,
            timeout_seconds=settings.ai_turn_timeout_seconds,
            min_seconds_between_calls=settings.ai_min_seconds_between_calls,
            tool_schema_compat=settings.ai_tool_schema_compat,
        )
    if settings.ai_provider == "anthropic":
        assert settings.ai_model is not None
        assert settings.anthropic_api_key is not None
        return AnthropicProvider(model=settings.ai_model, api_key=settings.anthropic_api_key)
    if settings.ai_provider == "demo":
        return DemoProvider()
    return FakeProvider()


def create_app(
    settings: Settings | None = None,
    provider: LlmProvider | None = None,
    api_transport: Any | None = None,
) -> FastAPI:
    cfg = settings if settings is not None else load_settings()
    llm = provider if provider is not None else build_provider(cfg)
    logger = _configure_logger()

    if cfg.endpoint_kind == "remote":
        logger.warning(
            json.dumps(
                {
                    "event": "remote_ai_provider_enabled",
                    "provider": cfg.ai_provider,
                    "host": cfg.endpoint_host,
                },
                separators=(",", ":"),
            )
        )

    app = FastAPI(title="Reconly AI Service", version="0.1.0", docs_url=None, redoc_url=None)

    @app.middleware("http")
    async def request_size_and_id_middleware(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        req_id = request.headers.get("x-request-id") or str(uuid.uuid4())
        request.state.request_id = req_id

        content_length = request.headers.get("content-length")
        if content_length is not None:
            try:
                if int(content_length) > MAX_REQUEST_BODY_BYTES:
                    return JSONResponse(
                        status_code=413,
                        content={
                            "type": "https://reconly.dev/problems/payload_too_large",
                            "title": "Payload Too Large",
                            "status": 413,
                            "detail": "Request body exceeds 64 KiB limit",
                            "code": "payload_too_large",
                            "request_id": req_id,
                        },
                    )
            except ValueError:
                pass

        body = await request.body()
        if len(body) > MAX_REQUEST_BODY_BYTES:
            return JSONResponse(
                status_code=413,
                content={
                    "type": "https://reconly.dev/problems/payload_too_large",
                    "title": "Payload Too Large",
                    "status": 413,
                    "detail": "Request body exceeds 64 KiB limit",
                    "code": "payload_too_large",
                    "request_id": req_id,
                },
            )

        return await call_next(request)

    @app.exception_handler(Exception)
    async def global_exception_handler(request: Request, _exc: Exception) -> JSONResponse:
        req_id = getattr(request.state, "request_id", str(uuid.uuid4()))
        _log_json(logger, {"event": "unhandled_error", "request_id": req_id})
        return JSONResponse(
            status_code=500,
            content={
                "type": "https://reconly.dev/problems/internal_error",
                "title": "Internal Server Error",
                "status": 500,
                "detail": "An unexpected error occurred",
                "code": "internal_error",
                "request_id": req_id,
            },
        )

    @app.get("/healthz")
    async def healthz() -> dict[str, str]:
        return {
            "status": "ok",
            "provider": cfg.ai_provider,
            "model": llm.model_name,
            "prompt_version": PROMPT_VERSION,
            "endpoint": cfg.endpoint_kind,
        }

    @app.post("/v1/investigate", response_model=InvestigateResponse)
    async def investigate(request: Request) -> JSONResponse:
        req_id = getattr(request.state, "request_id", str(uuid.uuid4()))
        raw_bytes = await request.body()
        try:
            payload = json.loads(raw_bytes)
            req_model = InvestigateRequest.model_validate(payload)
        except (json.JSONDecodeError, ValidationError):
            return JSONResponse(
                status_code=422,
                content={
                    "type": "https://reconly.dev/problems/validation_failed",
                    "title": "Validation Failed",
                    "status": 422,
                    "detail": "Invalid investigation request",
                    "code": "validation_failed",
                    "request_id": req_id,
                },
            )

        async with ApiToolClient(
            base_url=cfg.api_base_url,
            transport=api_transport,
        ) as api_client:
            result = await run_investigation(req_model, cfg, llm, api_client)

        _log_json(
            logger,
            {
                "event": "investigate_completed",
                "request_id": req_id,
                "message_id": str(req_model.message_id),
                "status": result.status,
                "tool_names": [tc.tool for tc in result.tool_calls],
                "tool_call_count": len(result.tool_calls),
                "input_tokens": result.usage.input_tokens,
                "output_tokens": result.usage.output_tokens,
                "latency_ms": result.latency_ms,
                "model": result.model,
            },
        )
        return JSONResponse(status_code=200, content=result.model_dump(mode="json"))

    return app


def get_app() -> FastAPI:
    return create_app()
