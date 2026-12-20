# Reconly — AI-Powered Payment Reconciliation & Investigation Platform

> **Don't just find financial discrepancies. Investigate them.**

Reconly is a payment reconciliation and investigation platform designed to compare payment-gateway records with bank-statement data, identify discrepancies, and help finance teams investigate them using evidence-backed AI assistance.

It combines a **deterministic reconciliation engine** with an **AI investigation assistant**: matching decisions remain explainable and reproducible, while AI helps analysts understand exceptions and decide what to investigate next. Humans retain full control over financial decisions.

> **Project Status:** Design & planning phase. The repository currently contains architecture and system design documentation ([ReconAI system design.pdf](./ReconAI%20system%20design.pdf)). Setup instructions will be added as the application scaffold is implemented.

---

## Contents

- [Why Reconly?](#why-reconly)
- [Core Capabilities](#core-capabilities)
- [How It Works](#how-it-works)
- [Architecture](#architecture)
- [Technology Stack](#technology-stack)
- [Reconciliation Outcomes](#reconciliation-outcomes)
- [AI Investigation & Safety](#ai-investigation--safety)
- [Roadmap](#roadmap)
- [Repository Structure](#repository-structure)
- [Current Scope & Limitations](#current-scope--limitations)
- [Contributing](#contributing)

---

## Why Reconly?

A business often tracks an order in its application, a payment and settlement record in a payment gateway, and a corresponding credit or debit in its bank statement. These records frequently differ due to:

- Settlement delays and time-zone or date-format differences
- Gateway fees and taxes
- Missing or inconsistent transaction references
- Duplicate records or repeated imports
- Partial settlements, refunds, chargebacks, or adjustments

Checking these manually is slow and makes it hard to trace why a discrepancy happened. Reconly provides a single workspace to import records, reconcile them with explicit rules, investigate exceptions, and maintain an auditable decision history.

---

## Core Capabilities

1. **Multi-source CSV ingestion** — Import, preview, and validate gateway and bank-statement CSVs; map provider columns to a canonical transaction model; detect duplicates and malformed rows; preserve original source records and batch checksums.
2. **Deterministic reconciliation engine** — Versioned, LLM-independent rules that run in stages: exact reference matching, amount/date-window matching, fee-aware matching, and candidate suggestions (never forcing a match when candidates are ambiguous).
3. **Exception management** — Inspect expected vs. observed amounts, differences, related records, rule explanations, severity, ownership, investigation notes, and reviewer approvals.
4. **AI-assisted investigation** — Summarize why a transaction was flagged, retrieve related records via read-only tools, suggest probable causes and next steps, and draft investigation notes for human review.
5. **Financial operations dashboard** — Track imported counts, matched vs. unmatched totals, amount mismatches, pending settlements, duplicates, and reconciliation trends.
6. **Auditability & access control** — Organization-level tenant isolation, role-based access control (admin, analyst, reviewer, auditor), append-only audit logs, and reproducible runs.

---

## How It Works

```mermaid
flowchart TD
    A[Gateway CSV] --> C[Upload, Preview and Validation]
    B[Bank Statement CSV] --> C
    C --> D[Column Mapping and Normalization]
    D --> E[(PostgreSQL)]
    E --> F[Deterministic Reconciliation Engine]
    F --> G{Reconciliation Outcome}
    G -->|Matched| H[Matched Transactions]
    G -->|Exception| I[Exception Workspace]
    I --> J[AI Investigation Assistant]
    J --> K[Read-only Evidence Tools]
    K --> E
    J --> L[Evidence-backed Suggestions]
    L --> M[Human Analyst Review]
    M --> N[Reviewer Approval, if Required]
    N --> O[Audit History and Reports]
    H --> O
```

---

## Architecture

Reconly is designed as a **modular monolith** for the core application paired with a dedicated AI service:

```mermaid
flowchart TB
    U[Web Client: React + TypeScript]
    API[Node.js + Express API]
    DB[(PostgreSQL)]
    AI[Python + FastAPI AI Service]
    LLM[LLM Provider]
    MCP[Optional MCP Server]

    U --> API
    API --> DB
    API --> AI
    AI --> API
    AI --> LLM
    MCP --> API
```

### Key Engineering Decisions

- **Integer minor currency units** for all financial arithmetic (e.g. ₹1,000.50 stored as `100050` paise) — never floating-point math.
- **Immutable source records** — original imported rows are preserved.
- **Idempotent imports and runs** — retries do not create duplicate financial records.
- **Versioned matching rules** — every reconciliation run records the rule version used.
- **LLM-independent matching** — reconciliation results are strictly deterministic.
- **Server-side authorization** — organization and role permissions are enforced on all API routes and AI tools.

---

## Technology Stack

| Layer | Technology |
| --- | --- |
| Frontend | React, TypeScript |
| Backend API | Node.js, Express, TypeScript |
| Database | PostgreSQL |
| AI Service | Python, FastAPI |
| AI Integration | LLM tool calling, optional MCP interface |
| Local Environment | Docker, Docker Compose |
| CI/CD | GitHub Actions |

---

## Reconciliation Outcomes

| Outcome | Meaning |
| --- | --- |
| `MATCHED` | Records agree under a defined matching rule |
| `AMOUNT_MISMATCH` | Related references exist, but amounts differ |
| `MISSING_IN_BANK` | A gateway record has no corresponding bank record |
| `MISSING_IN_GATEWAY` | A bank record has no corresponding gateway record |
| `PENDING_OR_DELAYED` | Settlement is within or beyond the configured delay window |
| `DUPLICATE` | Repeated source record or duplicate transaction candidate |
| `FEE_OR_TAX_DIFFERENCE` | Difference may be explained by fee or tax components |
| `AMBIGUOUS` | Multiple plausible matching candidates exist |
| `REQUIRES_REVIEW` | Insufficient evidence or policy threshold not met |
| `IGNORED_OR_EXCLUDED` | Excluded by an authorized user with a recorded reason |

---

## AI Investigation & Safety

The AI assistant is a **decision-support tool**, never the reconciliation authority.

### Scoped Read-Only Tools

- `get_exception_details(exception_id)`
- `get_related_transactions(exception_id)`
- `get_reconciliation_run_summary(run_id)`
- `get_matching_rule_explanation(exception_id)`
- `search_transactions(filters)`
- `get_source_import_summary(batch_id)`

### Guardrails

The AI assistant must **never**:

- Initiate payments, refunds, or any money movement
- Modify bank or gateway records
- Confirm, alter, or override reconciliation matches
- Resolve, dismiss, or approve exceptions
- Change reconciliation rules
- Execute arbitrary SQL or shell commands
- Access records outside the user's organization

---

## Roadmap

| Phase | Focus | Exit Goal |
| --- | --- | --- |
| 1 | Repository, database, authentication | Secure application foundation |
| 2 | CSV import and normalization | Validated, repeatable imports |
| 3 | Deterministic reconciliation | Reproducible matching outcomes |
| 4 | Exception workflow | Assignment, notes, resolution, review, and audit |
| 5 | Dashboard and reports | Complete primary user journey |
| 6 | AI investigation assistant | Evidence-backed read-only investigation |
| 7 | Security and quality | Authorization, automated tests, and performance checks |
| 8 | Deployment and documentation | Accessible demo and technical documentation |
| 9 | Historical intelligence & simulator | Similar-case lookup and what-if rule testing |
| 10 | Prediction, anomaly detection & MCP | Settlement delay prediction, anomaly alerts, and MCP |

---

## Repository Structure

Current repository contents:

```text
Reconly/
└── docs/
    ├── README.md
    └── ReconAI system design.pdf
```

---

## Current Scope & Limitations

- Designed initially for synthetic/sample CSV data — does not connect to live bank accounts or payment gateways.
- Does not initiate payments, refunds, or modify source financial records.
- AI recommendations always require human review.

---

## Contributing

1. Open an issue describing the problem or proposed improvement.
2. Create a feature branch from `master`.
3. Add or update tests alongside your changes and keep financial calculations deterministic.
4. Open a pull request with a clear summary.

> Never include real financial data, credentials, or customer information in issues, fixtures, screenshots, or pull requests.
