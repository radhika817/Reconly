# Reconly --- AI-Powered Payment Reconciliation & Investigation Platform

> **Don't just find financial discrepancies. Investigate them.**

ReconAI is a payment reconciliation and investigation platform designed
to compare payment-gateway records with bank-statement data, identify
discrepancies, and help finance teams investigate them using
evidence-backed AI assistance.

The project combines a **deterministic reconciliation engine** with an
**AI investigation assistant**. Matching decisions remain explainable
and reproducible, while AI helps analysts understand exceptions and
decide what to investigate next. Humans retain control over financial
decisions.

> **Project status:** Initial development / planned feature set. Update
> this README as features are implemented and verified. The first
> release is designed for synthetic/sample CSV data and is not connected
> to live financial accounts.

------------------------------------------------------------------------

## Contents

-   [Why ReconAI?](#why-reconai)
-   [Product capabilities](#product-capabilities)
-   [How it works](#how-it-works)
-   [What makes it different](#what-makes-it-different)
-   [Architecture](#architecture)
-   [Technology stack](#technology-stack)
-   [Getting started](#getting-started)
-   [Configuration](#configuration)
-   [Sample workflow](#sample-workflow)
-   [Reconciliation outcomes](#reconciliation-outcomes)
-   [AI investigation and safety](#ai-investigation-and-safety)
-   [Planned roadmap](#planned-roadmap)
-   [Testing and quality](#testing-and-quality)
-   [Security and data handling](#security-and-data-handling)
-   [Project structure](#project-structure)
-   [Current limitations](#current-limitations)
-   [Contributing](#contributing)
-   [License](#license)

------------------------------------------------------------------------

## Why ReconAI?

A business may have an order record in its application, a payment record
from a gateway, a settlement record from that gateway, and a
corresponding credit or debit in its bank statement.

These records can differ because of:

-   Settlement delays.
-   Gateway fees and taxes.
-   Missing or inconsistent transaction references.
-   Duplicate records or imports.
-   Partial settlements.
-   Refunds, chargebacks, or adjustments.
-   Different date formats, time zones, and provider-specific CSV
    structures.

Checking these records manually is time-consuming and makes it difficult
to trace why a discrepancy occurred.

ReconAI aims to provide one workspace where teams can import financial
records, reconcile them using explicit rules, investigate exceptions,
and maintain an auditable history of decisions.

## Product capabilities

### 1. Multi-source data ingestion

-   Import payment-gateway and bank-statement CSV files.
-   Preview and validate data before importing.
-   Map provider-specific columns to a canonical transaction format.
-   Detect malformed rows and duplicate records.
-   Preserve original source data for traceability.
-   Track import batches, checksums, and import summaries.

The initial release uses sample data. Provider-specific live
integrations are a later consideration.

### 2. Deterministic reconciliation engine

The reconciliation engine is independent of the LLM. It applies
versioned, testable rules to identify relationships between records.

Planned matching stages:

1.  **Exact reference matching** --- match trusted common transaction
    references.
2.  **Amount and date-window matching** --- compare amount, currency,
    direction, and configurable time windows.
3.  **Fee-aware matching** --- compare gross amount, fees, taxes, and
    net settlement amount.
4.  **Candidate suggestions** --- present plausible matches for human
    review when evidence is insufficient.

The engine must not force a match when multiple candidates are equally
plausible.

### 3. Exception management

Analysts can inspect exceptions with:

-   Expected and observed amounts.
-   Difference and currency.
-   Related transaction records and references.
-   Matching evidence and rule explanations.
-   Severity and ownership.
-   Investigation notes and activity history.
-   Resolution reason and reviewer decision.

### 4. AI-assisted investigation

The AI assistant helps analysts understand exceptions. It can:

-   Summarize why a transaction was flagged.
-   Explain expected-versus-observed differences.
-   Retrieve related records through approved read-only tools.
-   Suggest possible causes and next investigation steps.
-   Draft an investigation note for human review.
-   Refer to evidence and communicate uncertainty.

AI suggestions are not financial decisions. An authorized human must
make and record the final decision.

### 5. Financial operations dashboard

The dashboard is intended to show:

-   Imported gateway and bank transaction counts.
-   Matched and unmatched counts and amounts.
-   Amount mismatches and total differences.
-   Pending or delayed settlements.
-   Duplicate records.
-   Open exceptions.
-   Recent imports and reconciliation runs.
-   Reconciliation trends over time.

### 6. Auditability and access control

-   Organization-level data separation.
-   Role-based access for admins, analysts, reviewers, and auditors.
-   Append-only application audit history.
-   Versioned reconciliation rules.
-   Reproducible reconciliation runs.
-   Permission-controlled exports and exception decisions.

------------------------------------------------------------------------

## How it works

``` mermaid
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

### Main workflow

1.  The user signs in and opens an organization workspace.
2.  The user uploads gateway and bank CSV files.
3.  ReconAI validates the files and previews their contents.
4.  The user maps provider-specific columns to the canonical transaction
    model.
5.  The system stores source records and normalized transactions.
6.  The user starts a reconciliation run for selected sources and dates.
7.  The deterministic engine matches records and classifies exceptions.
8.  The analyst reviews exceptions and can request AI assistance.
9.  The AI retrieves permitted evidence and proposes investigation
    steps.
10. The analyst records a decision; a reviewer approves it when policy
    requires.
11. The system records important actions and makes permitted reports
    available.

------------------------------------------------------------------------

## What makes it different?

Reconciliation itself is an established financial operations process.
ReconAI's intended differentiation is the combination of reconciliation,
investigation, historical intelligence, and safe experimentation.

  -----------------------------------------------------------------------
  Capability                          Purpose
  ----------------------------------- -----------------------------------
  Evidence-backed AI investigation    Explains exceptions using records
                                      retrieved from approved tools

  Historical resolution intelligence  Finds similar previously approved
                                      cases and suggests possible
                                      explanations

  What-if rule simulator              Shows how proposed matching-rule
                                      changes could affect results before
                                      adoption

  Settlement prediction               Estimates likely settlement delays
                                      using historical timing patterns

  Anomaly detection                   Highlights unusual changes in fees,
                                      delays, duplicates, or failure
                                      rates

  Reconciliation graph                Shows relationships between orders,
                                      payments, settlements, and bank
                                      entries

  Natural-language analytics          Lets authorized users ask questions
                                      about reconciliation data

  MCP interface                       Makes approved read-only
                                      capabilities accessible to
                                      compatible MCP clients
  -----------------------------------------------------------------------

These are product directions and roadmap items; do not assume they are
implemented in the current build.

------------------------------------------------------------------------

## Architecture

The initial design uses a **modular monolith** for the main application,
with a separately deployable AI service where useful. This keeps the
first version straightforward while preserving clear module boundaries.

``` mermaid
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

### Main components

-   **Web application:** authentication, imports, dashboard, transaction
    explorer, exception workspace, and reports.
-   **Backend API:** authorization, organizations, data sources,
    imports, reconciliation runs, exception workflows, and audit events.
-   **PostgreSQL:** source of truth for organizations, imports,
    normalized transactions, reconciliation results, exceptions, and
    audit history.
-   **AI service:** exception investigation and evidence-backed
    explanations through narrowly scoped tools.
-   **MCP interface (optional):** exposes approved capabilities to
    compatible MCP clients without granting unrestricted database or
    system access.

### Key engineering decisions

-   Use integer minor currency units for all financial arithmetic. For
    example, ₹1,000.50 is stored as `100050` paise.
-   Never use JavaScript floating-point values for financial
    comparisons.
-   Preserve original imported records; do not overwrite source data.
-   Make imports and reconciliation runs idempotent.
-   Version matching rules and store the rule version used by each run.
-   Keep the reconciliation engine deterministic and independent of the
    LLM.
-   Enforce organization and role permissions on the server, including
    inside AI tools.

------------------------------------------------------------------------

## Technology stack

The following is the proposed stack. Update it to reflect the actual
implementation.

  Layer               Technology
  ------------------- --------------------------------------------------------
  Frontend            React, TypeScript
  Backend API         Node.js, Express, TypeScript
  Database            PostgreSQL
  AI service          Python, FastAPI
  AI integration      LLM tool calling; MCP interface where required
  Local environment   Docker, Docker Compose
  Testing             Unit, integration, end-to-end, and AI evaluation tests
  CI/CD               GitHub Actions or an equivalent CI platform

------------------------------------------------------------------------

## Getting started

> The commands below describe the intended local setup. They may need
> adjustment to match the repository as implementation evolves.

### Prerequisites

-   Node.js and npm.
-   Python 3.11 or later.
-   PostgreSQL, or Docker with Docker Compose.
-   Git.

### 1. Clone the repository

``` bash
git clone <YOUR_REPOSITORY_URL>
cd <YOUR_REPOSITORY_DIRECTORY>
```

### 2. Configure environment variables

Create local environment files from the examples provided by the
project:

``` bash
cp .env.example .env
```

If the frontend, API, and AI service have separate environment files,
copy each corresponding example file. Never commit real secrets or
credentials.

### 3. Start PostgreSQL

If the repository includes a Docker Compose configuration:

``` bash
docker compose up -d
```

### 4. Install dependencies

Run the install command in each application directory once the
repository structure is in place.

For a Node.js application:

``` bash
npm install
```

For the Python AI service:

``` bash
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

On Windows PowerShell, activate the environment with:

``` powershell
.venv\Scripts\Activate.ps1
```

### 5. Apply database migrations

Run the migration command configured by the backend project. The exact
command depends on the migration tool selected during implementation.

### 6. Start the services

Start the API, frontend, and AI service using the scripts defined in
their respective `package.json` or Python project configuration.

> Add the verified commands and local URLs here after the first working
> end-to-end setup. Do not publish placeholder commands as tested
> instructions.

------------------------------------------------------------------------

## Configuration

Use environment variables for configuration. A future `.env.example`
should document the variables actually required by the implementation,
such as:

  Variable           Purpose
  ------------------ -----------------------------------------------
  `DATABASE_URL`     PostgreSQL connection string
  `PORT`             Backend API port
  `AI_SERVICE_URL`   Internal URL of the AI service
  `LLM_API_KEY`      LLM provider credential, if used
  `JWT_SECRET`       Authentication signing secret, if JWT is used
  `NODE_ENV`         Runtime environment

These names are illustrative. Keep secrets out of source control, logs,
frontend bundles, and error responses.

------------------------------------------------------------------------

## Sample workflow

A sample reconciliation scenario:

  Source                     Reference         Amount
  -------------------------- ------------ -----------
  Gateway payment            `PAY-1001`     ₹1,000.00
  Gateway fee                `FEE-1001`        ₹25.00
  Gateway tax                `TAX-1001`         ₹5.00
  Expected bank settlement   `SET-1001`       ₹970.00
  Bank credit                `UTR-9001`       ₹970.00

If the source records support the fee and tax components, the system can
explain the settlement relationship:

``` text
Gross payment:  ₹1,000.00
Gateway fee:       ₹25.00
Tax:                ₹5.00
Expected net:      ₹970.00
Observed credit:   ₹970.00
Difference:          ₹0.00
```

The system should retain the evidence and the rule used to reach the
result.

------------------------------------------------------------------------

## Reconciliation outcomes

The initial specification defines these outcomes:

  -----------------------------------------------------------------------
  Outcome                             Meaning
  ----------------------------------- -----------------------------------
  `MATCHED`                           Records agree under a defined
                                      matching rule

  `AMOUNT_MISMATCH`                   Related references appear to exist,
                                      but amounts differ

  `MISSING_IN_BANK`                   A gateway record has no
                                      corresponding bank record

  `MISSING_IN_GATEWAY`                A bank record has no corresponding
                                      gateway record

  `PENDING_OR_DELAYED`                A settlement may still be within or
                                      beyond the configured delay window

  `DUPLICATE`                         A repeated source record or
                                      duplicate transaction candidate was
                                      detected

  `FEE_OR_TAX_DIFFERENCE`             A difference may be explained by
                                      fee or tax components

  `AMBIGUOUS`                         More than one plausible matching
                                      candidate exists

  `REQUIRES_REVIEW`                   Evidence is insufficient or a
                                      policy threshold was not met

  `IGNORED_OR_EXCLUDED`               An authorized user excluded a
                                      record with a reason
  -----------------------------------------------------------------------

A suggested match is not automatically a confirmed match unless
configured rules are satisfied or the required human approval is
recorded.

------------------------------------------------------------------------

## AI investigation and safety

The AI assistant is a decision-support component, not the reconciliation
authority.

### Intended read-only tools

Examples of narrowly scoped tools:

-   `get_exception_details(exception_id)`
-   `get_related_transactions(exception_id)`
-   `get_reconciliation_run_summary(run_id)`
-   `get_matching_rule_explanation(exception_id)`
-   `search_transactions(filters)`
-   `get_source_import_summary(batch_id)`

Every tool must validate arguments, enforce organization-level
permissions, limit returned data, and record tool calls and outcomes.

### AI must never

-   Initiate payments or refunds.
-   Change bank or gateway records.
-   Confirm or alter reconciliation matches.
-   Resolve, dismiss, or approve exceptions.
-   Change reconciliation rules.
-   Execute arbitrary SQL or shell commands.
-   Access records outside the user's organization.

AI responses should identify the evidence used, label recommendations as
suggestions, and state when the available information is insufficient.

------------------------------------------------------------------------

## Planned roadmap

  -----------------------------------------------------------------------
  Phase                   Focus                   Exit goal
  ----------------------- ----------------------- -----------------------
  1                       Repository, database,   Secure application
                          authentication          foundation

  2                       CSV import and          Validated, repeatable
                          normalization           imports

  3                       Deterministic           Reproducible matching
                          reconciliation          outcomes

  4                       Exception workflow      Assignment, notes,
                                                  resolution, review, and
                                                  audit

  5                       Dashboard and reports   Complete primary user
                                                  journey

  6                       AI investigation        Evidence-backed
                          assistant               read-only investigation

  7                       Security and quality    Authorization,
                                                  automated tests, and
                                                  performance checks

  8                       Deployment and          Accessible demo and
                          documentation           technical documentation

  9                       Historical intelligence Better investigation
                          and simulator           and safer rule
                                                  experimentation

  10                      Prediction, anomaly     Advanced intelligence
                          detection, and MCP      and extensibility
  -----------------------------------------------------------------------

The first priority is a correct import-to-reconciliation-to-exception
workflow. Advanced AI features should be added only after the
deterministic engine is reliable and tested.

------------------------------------------------------------------------

## Testing and quality

The project should include:

-   **Unit tests:** amount handling, date-window logic, fee
    calculations, matching rules, and classification.
-   **Integration tests:** imports, database persistence, reconciliation
    runs, exception workflows, and authorization.
-   **End-to-end tests:** sign-in, upload, preview, import, reconcile,
    investigate, review, and export.
-   **Idempotency tests:** repeated imports and retries must not create
    duplicate financial records.
-   **Tenant-isolation tests:** users must not access another
    organization's records.
-   **AI evaluation:** explanation correctness, evidence citation
    correctness, unsupported-claim rate, tool-selection accuracy,
    unsafe-action refusal, latency, and cost.

Publish measured results only. Do not claim accuracy, throughput,
latency, or cost figures without running and documenting the relevant
tests.

------------------------------------------------------------------------

## Security and data handling

-   Use secure password hashing such as Argon2id or appropriately
    configured bcrypt.
-   Validate all input on the server.
-   Enforce role-based access control on backend routes and AI tools.
-   Apply upload size, row-count, and API rate limits.
-   Treat uploaded file contents and transaction descriptions as
    untrusted data.
-   Protect uploaded files from public access.
-   Avoid logging full financial rows, credentials, or tokens.
-   Keep audit records append-only from the application's perspective.
-   Use synthetic data for the initial demo.

------------------------------------------------------------------------

## Project structure

Proposed repository layout:

``` text
reconai/
├── apps/
│   ├── web/                    # React + TypeScript frontend
│   └── api/                    # Node.js + Express API
├── services/
│   └── ai-service/             # Python + FastAPI AI service
├── packages/
│   └── shared/                 # Shared types and schemas, if needed
├── database/
│   ├── migrations/
│   └── seed/
├── samples/
│   ├── gateway-transactions.csv
│   └── bank-statement.csv
├── docs/
│   ├── architecture.md
│   ├── database-design.md
│   ├── matching-rules.md
│   ├── security.md
│   └── decisions/
├── tests/
│   ├── fixtures/
│   └── e2e/
├── docker-compose.yml
├── .env.example
├── .gitignore
└── README.md
```

The structure may evolve as implementation decisions are finalized.

------------------------------------------------------------------------

## Current limitations

-   The initial version is designed for synthetic/sample CSV data.
-   It does not connect to live bank accounts or payment gateways.
-   It does not initiate payments, refunds, or other money movement.
-   It does not modify source financial records.
-   Provider-specific live integrations, advanced prediction, and
    anomaly detection are future work unless explicitly implemented.
-   AI recommendations require human review.

------------------------------------------------------------------------

## Contributing

Contributions are welcome.

1.  Create an issue describing the problem or proposed improvement.
2.  Create a feature branch.
3.  Add or update tests for the change.
4.  Keep financial calculations deterministic and covered by tests.
5.  Document relevant API, schema, or architecture changes.
6.  Open a pull request with a clear summary and test evidence.

Do not include real financial data, credentials, or customer information
in issues, test fixtures, screenshots, or pull requests.

------------------------------------------------------------------------

## License

No license has been specified yet. Add a `LICENSE` file and update this
section before distributing or accepting external contributions.
