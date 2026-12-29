-- Phase 6, step 6a: AI investigation tables (ai_sessions, ai_messages, ai_tool_calls).

CREATE TABLE ai_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  exception_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id),
  status text NOT NULL DEFAULT 'open'
    CONSTRAINT chk_ai_sessions_status
      CHECK (status IN ('open', 'closed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_ai_sessions_id_org
    UNIQUE (id, org_id),
  CONSTRAINT fk_ai_sessions_exception_org
    FOREIGN KEY (exception_id, org_id) REFERENCES exceptions(id, org_id)
);

CREATE INDEX idx_ai_sessions_org_exception
  ON ai_sessions (org_id, exception_id, created_at DESC, id DESC);

COMMENT ON TABLE ai_sessions IS 'Tenant-scoped AI investigation sessions tied to a single exception and user.';
COMMENT ON COLUMN ai_sessions.exception_id IS 'Target exception (composite FK guarantees same-org ownership).';
COMMENT ON COLUMN ai_sessions.status IS 'Session lifecycle state: open or closed.';

ALTER TABLE ai_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_sessions FORCE ROW LEVEL SECURITY;

CREATE POLICY ai_sessions_tenant_select ON ai_sessions
  FOR SELECT
  TO reconly_app
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY ai_sessions_tenant_select ON ai_sessions IS 'Fail-closed tenant read isolation for ai_sessions.';

CREATE POLICY ai_sessions_tenant_insert ON ai_sessions
  FOR INSERT
  TO reconly_app
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY ai_sessions_tenant_insert ON ai_sessions IS 'Fail-closed tenant insert isolation for ai_sessions.';

CREATE POLICY ai_sessions_tenant_update ON ai_sessions
  FOR UPDATE
  TO reconly_app
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY ai_sessions_tenant_update ON ai_sessions IS 'Fail-closed tenant update isolation for ai_sessions.';

REVOKE ALL ON ai_sessions FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON ai_sessions TO reconly_app;

-- ---------------------------------------------------------------------------

CREATE TABLE ai_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  session_id uuid NOT NULL,
  role text NOT NULL
    CONSTRAINT chk_ai_messages_role
      CHECK (role IN ('user', 'assistant')),
  status text NOT NULL
    CONSTRAINT chk_ai_messages_status
      CHECK (status IN ('pending', 'complete', 'failed')),
  content text
    CONSTRAINT chk_ai_messages_content_len
      CHECK (content IS NULL OR char_length(content) <= 20000),
  structured jsonb,
  model text,
  prompt_version text,
  input_tokens int
    CONSTRAINT chk_ai_messages_input_tokens_nonneg
      CHECK (input_tokens IS NULL OR input_tokens >= 0),
  output_tokens int
    CONSTRAINT chk_ai_messages_output_tokens_nonneg
      CHECK (output_tokens IS NULL OR output_tokens >= 0),
  latency_ms int
    CONSTRAINT chk_ai_messages_latency_nonneg
      CHECK (latency_ms IS NULL OR latency_ms >= 0),
  failure_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CONSTRAINT uq_ai_messages_id_org
    UNIQUE (id, org_id),
  CONSTRAINT fk_ai_messages_session_org
    FOREIGN KEY (session_id, org_id) REFERENCES ai_sessions(id, org_id)
);

CREATE INDEX idx_ai_messages_org_session_created
  ON ai_messages (org_id, session_id, created_at ASC, id ASC);

COMMENT ON TABLE ai_messages IS 'User and assistant turns within an AI investigation session.';
COMMENT ON COLUMN ai_messages.status IS 'Turn state: pending, complete, or failed (user turns are complete on insert).';
COMMENT ON COLUMN ai_messages.structured IS 'Validated structured AI response JSONB written on completion (Phase 6b).';

ALTER TABLE ai_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_messages FORCE ROW LEVEL SECURITY;

CREATE POLICY ai_messages_tenant_select ON ai_messages
  FOR SELECT
  TO reconly_app
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY ai_messages_tenant_select ON ai_messages IS 'Fail-closed tenant read isolation for ai_messages.';

CREATE POLICY ai_messages_tenant_insert ON ai_messages
  FOR INSERT
  TO reconly_app
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY ai_messages_tenant_insert ON ai_messages IS 'Fail-closed tenant insert isolation for ai_messages.';

CREATE POLICY ai_messages_tenant_update ON ai_messages
  FOR UPDATE
  TO reconly_app
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY ai_messages_tenant_update ON ai_messages IS 'Fail-closed tenant update isolation for ai_messages.';

REVOKE ALL ON ai_messages FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON ai_messages TO reconly_app;

-- ---------------------------------------------------------------------------

CREATE TABLE ai_tool_calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  message_id uuid NOT NULL,
  tool text NOT NULL
    CONSTRAINT chk_ai_tool_calls_tool
      CHECK (tool IN (
        'get_exception_details',
        'get_related_transactions',
        'get_matching_rule_explanation',
        'get_reconciliation_run_summary',
        'search_transactions',
        'get_source_import_summary'
      )),
  args jsonb NOT NULL DEFAULT '{}'::jsonb,
  result_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL
    CONSTRAINT chk_ai_tool_calls_status
      CHECK (status IN ('ok', 'error', 'denied')),
  error_code text,
  latency_ms int NOT NULL
    CONSTRAINT chk_ai_tool_calls_latency_nonneg
      CHECK (latency_ms >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_ai_tool_calls_message_org
    FOREIGN KEY (message_id, org_id) REFERENCES ai_messages(id, org_id)
);

CREATE INDEX idx_ai_tool_calls_org_msg_created
  ON ai_tool_calls (org_id, message_id, created_at ASC, id ASC);

COMMENT ON TABLE ai_tool_calls IS 'Append-only log of every AI tool invocation (ok, error, or denied).';
COMMENT ON COLUMN ai_tool_calls.result_summary IS 'Counts and flags only (e.g. rowCount, truncated); never stores row content.';

ALTER TABLE ai_tool_calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_tool_calls FORCE ROW LEVEL SECURITY;

CREATE POLICY ai_tool_calls_tenant_select ON ai_tool_calls
  FOR SELECT
  TO reconly_app
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY ai_tool_calls_tenant_select ON ai_tool_calls IS 'Fail-closed tenant read isolation for ai_tool_calls.';

CREATE POLICY ai_tool_calls_tenant_insert ON ai_tool_calls
  FOR INSERT
  TO reconly_app
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY ai_tool_calls_tenant_insert ON ai_tool_calls IS 'Fail-closed tenant insert isolation for ai_tool_calls (append-only).';

REVOKE ALL ON ai_tool_calls FROM PUBLIC;
GRANT SELECT, INSERT ON ai_tool_calls TO reconly_app;

