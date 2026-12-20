-- Phase 1: Enable and force Row-Level Security and grant least-privilege access to reconly_app.

-- 1. Enable and force RLS on all tenant-scoped tables
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;

ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;

ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;

-- 2. audit_events: fail-closed SELECT and INSERT only; append-only for reconly_app
CREATE POLICY audit_events_select_org ON audit_events
  FOR SELECT
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY audit_events_select_org ON audit_events IS 'Allow reading audit events only for the active transaction app.org_id.';

CREATE POLICY audit_events_insert_org ON audit_events
  FOR INSERT
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY audit_events_insert_org ON audit_events IS 'Allow inserting audit events only for the active transaction app.org_id.';

REVOKE ALL ON audit_events FROM reconly_app;
GRANT SELECT, INSERT ON audit_events TO reconly_app;

-- 3. memberships: SELECT by active org or caller user_id; writes scoped to active org
CREATE POLICY memberships_select_org_or_user ON memberships
  FOR SELECT
  USING (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    OR user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
  );

COMMENT ON POLICY memberships_select_org_or_user ON memberships IS 'Allow reading memberships for the active org or for the authenticated user listing their orgs.';

CREATE POLICY memberships_insert_org ON memberships
  FOR INSERT
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY memberships_insert_org ON memberships IS 'Allow creating memberships only within the active transaction app.org_id.';

CREATE POLICY memberships_update_org ON memberships
  FOR UPDATE
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY memberships_update_org ON memberships IS 'Allow updating memberships only within the active transaction app.org_id.';

CREATE POLICY memberships_delete_org ON memberships
  FOR DELETE
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY memberships_delete_org ON memberships IS 'Allow deleting memberships only within the active transaction app.org_id.';

GRANT SELECT, INSERT, UPDATE, DELETE ON memberships TO reconly_app;

-- 4. organizations: SELECT when active org or user has a membership; no app writes in Phase 1
CREATE POLICY organizations_select_active_or_member ON organizations
  FOR SELECT
  USING (
    id = NULLIF(current_setting('app.org_id', true), '')::uuid
    OR EXISTS (
      SELECT 1
      FROM memberships m
      WHERE m.org_id = organizations.id
        AND m.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
    )
  );

COMMENT ON POLICY organizations_select_active_or_member ON organizations IS 'Allow reading an organization only when it is the active org or the caller is a member.';

REVOKE ALL ON organizations FROM reconly_app;
GRANT SELECT ON organizations TO reconly_app;

-- 5. users: intentionally global table for sign-in and profile management
GRANT SELECT, INSERT, UPDATE ON users TO reconly_app;

