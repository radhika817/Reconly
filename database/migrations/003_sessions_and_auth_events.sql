-- Phase 1, Step 4: Global sessions and insert-only auth_events tables.

CREATE TABLE sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  token_hash TEXT NOT NULL UNIQUE,
  csrf_token TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  ip INET,
  user_agent TEXT
);

COMMENT ON TABLE sessions IS 'Server-side authentication sessions; stores SHA-256 token hashes and per-session CSRF tokens.';

CREATE INDEX sessions_user_id_idx ON sessions (user_id);
CREATE INDEX sessions_expires_at_idx ON sessions (expires_at);

CREATE TABLE auth_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  event_type TEXT NOT NULL CHECK (
    event_type IN ('login_success', 'login_failure', 'logout', 'lockout', 'session_expired')
  ),
  user_id UUID REFERENCES users(id),
  email_hash TEXT,
  ip INET,
  request_id TEXT,
  reason TEXT
);

COMMENT ON TABLE auth_events IS 'Global insert-only authentication audit log; stores SHA-256 email_hash rather than plaintext failed-login emails.';

CREATE INDEX auth_events_email_hash_occurred_idx ON auth_events (email_hash, occurred_at DESC);

-- Both sessions and auth_events are intentionally global (not tenant-scoped), like users.
-- Enable and force RLS with explicit permissive policies for reconly_app so every table
-- has an explicit access posture and no implicit default-deny surprises.
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions FORCE ROW LEVEL SECURITY;

CREATE POLICY sessions_app_all ON sessions
  FOR ALL
  TO reconly_app
  USING (true)
  WITH CHECK (true);

COMMENT ON POLICY sessions_app_all ON sessions IS 'Sessions are global (pre-tenant selection); API session service scopes queries by token_hash or user_id.';

ALTER TABLE auth_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_events FORCE ROW LEVEL SECURITY;

CREATE POLICY auth_events_app_select ON auth_events
  FOR SELECT
  TO reconly_app
  USING (true);

COMMENT ON POLICY auth_events_app_select ON auth_events IS 'Global auth events readable by reconly_app for lockout checks and security inspection.';

CREATE POLICY auth_events_app_insert ON auth_events
  FOR INSERT
  TO reconly_app
  WITH CHECK (true);

COMMENT ON POLICY auth_events_app_insert ON auth_events IS 'Global auth events insert-only for reconly_app.';

GRANT SELECT, INSERT, UPDATE, DELETE ON sessions TO reconly_app;

REVOKE ALL ON auth_events FROM reconly_app;
GRANT SELECT, INSERT ON auth_events TO reconly_app;

-- Allow organization inserts only when app.org_id matches the inserted organization id
-- (reconly_app still has SELECT-only grant on organizations).
CREATE POLICY organizations_insert_org ON organizations
  FOR INSERT
  WITH CHECK (id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY organizations_insert_org ON organizations IS 'Allow inserting an organization only when app.org_id matches its id (used by seed/provisioning); reconly_app has SELECT only.';
