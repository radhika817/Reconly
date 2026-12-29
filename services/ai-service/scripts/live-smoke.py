from __future__ import annotations

import asyncio
import json
import os
import sys

from reconly_ai.config import load_settings
from reconly_ai.investigate import run_investigation
from reconly_ai.providers import AnthropicProvider
from reconly_ai.schemas import InvestigateRequest
from reconly_ai.tools import ApiToolClient


async def main() -> None:
    if os.environ.get("AI_LIVE_SMOKE") != "1":
        print("Refusing to run: set AI_LIVE_SMOKE=1 to opt into live model calls.", file=sys.stderr)
        sys.exit(1)

    settings = load_settings()
    if (
        settings.ai_provider != "anthropic"
        or not settings.ai_model
        or not settings.anthropic_api_key
    ):
        print(
            "AI_PROVIDER=anthropic, AI_MODEL, and ANTHROPIC_API_KEY are required.", file=sys.stderr
        )
        sys.exit(1)

    req = InvestigateRequest(
        exception_id=os.environ["SMOKE_EXCEPTION_ID"],  # type: ignore[arg-type]
        org_id=os.environ["SMOKE_ORG_ID"],  # type: ignore[arg-type]
        message_id=os.environ["SMOKE_MESSAGE_ID"],  # type: ignore[arg-type]
        token=os.environ["SMOKE_AI_TOKEN"],
        question=os.environ.get("SMOKE_QUESTION", "Why did this exception occur?"),
    )

    provider = AnthropicProvider(model=settings.ai_model, api_key=settings.anthropic_api_key)
    async with ApiToolClient(settings.api_base_url) as api_client:
        res = await run_investigation(req, settings, provider, api_client)

    print(
        json.dumps(
            {
                "status": res.status,
                "answer": res.answer.model_dump(mode="json"),
                "resolved_citations": [c.model_dump(mode="json") for c in res.resolved_citations],
                "usage": res.usage.model_dump(mode="json"),
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    asyncio.run(main())
