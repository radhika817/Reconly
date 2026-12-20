# Reconly

### AI-Powered Payment Reconciliation Platform

**Every transaction accounted for. Every discrepancy explained.**

Reconly is a payment reconciliation platform designed to simplify the process of comparing payment gateway records with bank statements. It identifies matched transactions, highlights discrepancies, detects missing records, and helps users investigate exceptions with an AI-powered assistant.

## Overview

Financial reconciliation often involves manually comparing large datasets from multiple sources. This can be time-consuming and makes discrepancies difficult to investigate.

Reconly aims to make this process more efficient through automated transaction matching, exception management, and AI-assisted investigation.

## Key Features

- **Transaction Import:** Upload payment gateway and bank statement CSV files.
- **Automated Reconciliation:** Match transactions using configurable matching rules.
- **Discrepancy Detection:** Identify mismatched, missing, and duplicate transactions.
- **Exception Management:** Review, assign, track, and resolve reconciliation exceptions.
- **AI Investigation Assistant:** Analyze transaction evidence and suggest possible explanations for discrepancies.
- **Dashboard & Analytics:** Monitor reconciliation status and transaction summaries.
- **Audit Logs:** Maintain a traceable history of important user actions.
- **Reports:** Generate reconciliation summaries and export results.

## How It Works

1. Upload payment gateway and bank statement CSV files.
2. Validate and normalize transaction data.
3. Run the reconciliation engine.
4. Identify matched and unmatched transactions.
5. Investigate discrepancies using the AI assistant.
6. Review exceptions and track their resolution.

## Architecture

Reconly follows a modular architecture with a clear separation between:

- Frontend application
- Backend API
- Reconciliation engine
- Database and transaction storage
- AI investigation layer

The reconciliation engine is deterministic: matching decisions are based on defined rules. AI is used as an assistance layer for investigation, not as the authority for financial decisions.

## Tech Stack

The technology stack and implementation details will be documented as development progresses.

## Security & Reliability

- Secure authentication and authorization
- Input validation for imported files
- Controlled access to transaction data
- Audit logging
- AI-assisted investigation with read-only boundaries
- Human review for exception resolution

## Development Roadmap

- [ ] Project setup and architecture
- [ ] Dashboard UI
- [ ] CSV import and validation
- [ ] Transaction normalization
- [ ] Reconciliation engine
- [ ] Reconciliation results
- [ ] Exception management
- [ ] AI investigation assistant
- [ ] Reports and analytics
- [ ] Audit logs
- [ ] Testing and deployment

## Project Status

**Currently in development.**

Reconly is being developed as a portfolio engineering project using synthetic transaction data. It does not currently process real payments or move money.

## Project Goal

The goal is to build a production-oriented fintech application that combines backend engineering, data processing, financial workflows, and applied AI.

---

**Built with a focus on solving real-world engineering problems.**