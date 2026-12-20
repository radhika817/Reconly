# ADR 0003: Server-Side Session Cookie Authentication, CSRF, and Auth Audit Table

- **Status:** Accepted
- **Date:** 2026-12-21

## Context

Reconly needs revocable authentication, strict CSRF protection, per-account login lockout, and an audit trail for sign-in events. The system design PDF left session cookies vs. JWTs as an open decision, and noted that `audit_events` is organization-scoped (`org_id NOT NULL`).

## Decision

1. **Server-side session cookies (`reconly_sid`), not JWTs.**
   Sessions are stored in PostgreSQL (`sessions`). The cookie holds a 32-byte `crypto.randomBytes` base64url token; only its hex SHA-256 hash is stored in the database. Cookie attributes: `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` when `NODE_ENV=production`. Sliding idle expiry defaults to 30 minutes (`SESSION_IDLE_MINUTES`, updated at most once per minute to avoid write amplification) with a 12-hour absolute expiry (`SESSION_ABSOLUTE_HOURS`).

2. **Argon2id password hashing.**
   Passwords use `argon2` (`argon2id`) with OWASP-recommended constants (`memoryCost = 19456` KiB / 19 MiB, `timeCost = 2`, `parallelism = 1`). Successful logins check `needsRehash` and upgrade hashes transparently when parameters change.

3. **Synchronizer CSRF token + Origin verification.**
   Each session row stores a random `csrf_token` returned by `POST /auth/login` and `GET /me`. State-changing routes (`POST`, `PUT`, `PATCH`, `DELETE`) require `X-CSRF-Token` matching the session's `csrf_token` (compared via `crypto.timingSafeEqual`) **and** an `Origin` (or `Referer` fallback) matching `WEB_ORIGIN`. `POST /auth/login` is exempt from `X-CSRF-Token` (no session exists yet) but still enforces the `Origin` check.

4. **Deliberate deviation: global `auth_events` table for sign-in auditing.**
   Because `audit_events` requires `org_id` and sign-in/lockout/logout events occur at the user/global level before or outside a single organization context, sign-in events are recorded in a dedicated global, insert-only table `auth_events` (storing `email_hash` rather than plaintext email on failures).

## Consequences

- **Positive:**
  - Immediate session revocation on logout, session fixation prevention, and role/user deactivation.
  - No token secrets or PII in browser-accessible storage or failed-login audit logs.
  - Clean separation between global authentication events (`auth_events`) and tenant-scoped domain audit events (`audit_events`).
- **Negative / Trade-offs:**
  - Every authenticated request performs a fast indexed lookup on `sessions.token_hash` (and at most once per minute an update to `last_seen_at`).

