-- Phase 7, step 7a: Privileged cleanup SECURITY DEFINER helpers and maintenance.cleanup queue.

-- 1. Privileged age-based cleanup for idempotency_keys (reconly_app has no DELETE on idempotency_keys).
CREATE OR REPLACE FUNCTION public.cleanup_idempotency_keys(
  older_than interval,
  max_rows int
)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  deleted_count int;
BEGIN
  IF older_than IS NULL OR older_than < interval '0 seconds' THEN
    RAISE EXCEPTION 'older_than must be a non-negative interval';
  END IF;
  IF max_rows IS NULL OR max_rows < 1 OR max_rows > 5000 THEN
    RAISE EXCEPTION 'max_rows must be between 1 and 5000';
  END IF;

  WITH target AS (
    SELECT id
    FROM public.idempotency_keys
    WHERE created_at < pg_catalog.now() - older_than
    ORDER BY created_at ASC, id ASC
    LIMIT max_rows
  ),
  removed AS (
    DELETE FROM public.idempotency_keys k
    USING target t
    WHERE k.id = t.id
    RETURNING 1
  )
  SELECT pg_catalog.count(*)::int INTO deleted_count FROM removed;

  RETURN deleted_count;
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_idempotency_keys(interval, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cleanup_idempotency_keys(interval, int) TO reconly_app;

COMMENT ON FUNCTION public.cleanup_idempotency_keys(interval, int) IS
  'Owner-owned SECURITY DEFINER helper: deletes at most max_rows (1..5000) idempotency_keys older than older_than across orgs; no dynamic SQL or tenant arguments.';

-- 2. Cross-tenant discovery of expired exports (each export is then updated inside withTenant).
CREATE OR REPLACE FUNCTION public.list_expired_exports(
  max_rows int
)
RETURNS TABLE (
  id uuid,
  org_id uuid,
  storage_key text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF max_rows IS NULL OR max_rows < 1 OR max_rows > 5000 THEN
    RAISE EXCEPTION 'max_rows must be between 1 and 5000';
  END IF;

  RETURN QUERY
  SELECT e.id, e.org_id, e.storage_key
  FROM public.exports e
  WHERE e.status = 'succeeded'
    AND e.expires_at IS NOT NULL
    AND e.expires_at < pg_catalog.now()
  ORDER BY e.expires_at ASC, e.id ASC
  LIMIT max_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.list_expired_exports(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_expired_exports(int) TO reconly_app;

COMMENT ON FUNCTION public.list_expired_exports(int) IS
  'Owner-owned SECURITY DEFINER helper: lists up to max_rows (1..5000) succeeded exports past expires_at across orgs so the worker can expire each inside withTenant.';

-- 3. Pre-create maintenance.cleanup queue as owner (10 minute timeout, 2 retries).
SELECT pgboss.create_queue(
  'maintenance.cleanup',
  '{"policy":"standard","retryLimit":2,"retryDelay":60,"retryBackoff":true,"expireInSeconds":600}'::jsonb
);

