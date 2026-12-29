# Reconly AI Investigation Service

Isolated, read-only FastAPI service that investigates one reconciliation exception at a time using Reconly's `/api/v1/orgs/:orgId/ai-tools/*` endpoints.

- **Python requirement:** Python 3.11+ (verified with Python 3.14.6).
- **Zero DB access:** Connects only to `API_BASE_URL` using the per-message scoped bearer token passed in `POST /v1/investigate`.

## Local Setup

```bash
npm run ai:setup
npm run ai:check
```

