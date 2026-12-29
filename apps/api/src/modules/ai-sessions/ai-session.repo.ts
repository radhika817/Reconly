import type { PoolClient } from 'pg';

export interface AiSessionRow {
  id: string;
  org_id: string;
  exception_id: string;
  user_id: string;
  status: 'open' | 'closed';
  created_at: Date;
  updated_at: Date;
}

export interface AiMessageRow {
  id: string;
  org_id: string;
  session_id: string;
  role: 'user' | 'assistant';
  status: 'pending' | 'complete' | 'failed';
  content: string | null;
  structured: Record<string, unknown> | null;
  model: string | null;
  prompt_version: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  latency_ms: number | null;
  failure_code: string | null;
  created_at: Date;
  completed_at: Date | null;
}

export const aiSessionRepo = {
  async exceptionExists(client: PoolClient, exceptionId: string): Promise<boolean> {
    const res = await client.query<{ id: string }>(
      'SELECT id FROM exceptions WHERE id = $1 LIMIT 1',
      [exceptionId],
    );
    return res.rowCount !== null && res.rowCount > 0;
  },

  async insertSession(
    client: PoolClient,
    params: { orgId: string; exceptionId: string; userId: string },
  ): Promise<AiSessionRow> {
    const res = await client.query<AiSessionRow>(
      `INSERT INTO ai_sessions (org_id, exception_id, user_id, status)
       VALUES ($1, $2, $3, 'open')
       RETURNING id, org_id, exception_id, user_id, status, created_at, updated_at`,
      [params.orgId, params.exceptionId, params.userId],
    );
    return res.rows[0]!;
  },

  async findSessionForUser(
    client: PoolClient,
    params: { sessionId: string; orgId: string; userId: string },
  ): Promise<AiSessionRow | null> {
    const res = await client.query<AiSessionRow>(
      `SELECT id, org_id, exception_id, user_id, status, created_at, updated_at
       FROM ai_sessions
       WHERE id = $1 AND org_id = $2 AND user_id = $3
       LIMIT 1`,
      [params.sessionId, params.orgId, params.userId],
    );
    return res.rows[0] ?? null;
  },

  async insertUserAndPendingAssistantMessages(
    client: PoolClient,
    params: { orgId: string; sessionId: string; userMessageText: string },
  ): Promise<{ userMessage: AiMessageRow; assistantMessage: AiMessageRow }> {
    const userRes = await client.query<AiMessageRow>(
      `INSERT INTO ai_messages (org_id, session_id, role, status, content, completed_at)
       VALUES ($1, $2, 'user', 'complete', $3, now())
       RETURNING id, org_id, session_id, role, status, content, structured, model, prompt_version,
                 input_tokens, output_tokens, latency_ms, failure_code, created_at, completed_at`,
      [params.orgId, params.sessionId, params.userMessageText],
    );

    const assistantRes = await client.query<AiMessageRow>(
      `INSERT INTO ai_messages (org_id, session_id, role, status, content)
       VALUES ($1, $2, 'assistant', 'pending', NULL)
       RETURNING id, org_id, session_id, role, status, content, structured, model, prompt_version,
                 input_tokens, output_tokens, latency_ms, failure_code, created_at, completed_at`,
      [params.orgId, params.sessionId],
    );

    await client.query(
      `UPDATE ai_sessions SET updated_at = now() WHERE id = $1 AND org_id = $2`,
      [params.sessionId, params.orgId],
    );

    return {
      userMessage: userRes.rows[0]!,
      assistantMessage: assistantRes.rows[0]!,
    };
  },

  async completeAssistantMessage(
    client: PoolClient,
    params: {
      orgId: string;
      messageId: string;
      content: string;
      structured: Record<string, unknown>;
      model: string;
      promptVersion: string;
      inputTokens: number;
      outputTokens: number;
      latencyMs: number;
    },
  ): Promise<boolean> {
    const res = await client.query(
      `UPDATE ai_messages
       SET status = 'complete',
           content = $3,
           structured = $4::jsonb,
           model = $5,
           prompt_version = $6,
           input_tokens = $7,
           output_tokens = $8,
           latency_ms = $9,
           completed_at = now()
       WHERE id = $1 AND org_id = $2 AND role = 'assistant' AND status = 'pending'`,
      [
        params.messageId,
        params.orgId,
        params.content,
        JSON.stringify(params.structured),
        params.model,
        params.promptVersion,
        params.inputTokens,
        params.outputTokens,
        params.latencyMs,
      ],
    );
    return (res.rowCount ?? 0) > 0;
  },

  async failAssistantMessage(
    client: PoolClient,
    params: {
      orgId: string;
      messageId: string;
      failureCode: string;
      structured?: Record<string, unknown> | null;
      latencyMs?: number;
    },
  ): Promise<boolean> {
    const res = await client.query(
      `UPDATE ai_messages
       SET status = 'failed',
           failure_code = $3,
           structured = COALESCE($4::jsonb, structured),
           latency_ms = COALESCE($5, latency_ms),
           completed_at = now()
       WHERE id = $1 AND org_id = $2 AND role = 'assistant' AND status = 'pending'`,
      [
        params.messageId,
        params.orgId,
        params.failureCode,
        params.structured ? JSON.stringify(params.structured) : null,
        params.latencyMs ?? null,
      ],
    );
    return (res.rowCount ?? 0) > 0;
  },

  async findOpenSessionForUserException(
    client: PoolClient,
    params: { orgId: string; exceptionId: string; userId: string },
  ): Promise<AiSessionRow | null> {
    const res = await client.query<AiSessionRow>(
      `SELECT id, org_id, exception_id, user_id, status, created_at, updated_at
       FROM ai_sessions
       WHERE org_id = $1 AND exception_id = $2 AND user_id = $3 AND status = 'open'
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
      [params.orgId, params.exceptionId, params.userId],
    );
    return res.rows[0] ?? null;
  },

  async recoverStalePendingMessages(
    client: PoolClient,
    params: { orgId: string; userId: string; staleAfterSeconds: number },
  ): Promise<number> {
    const res = await client.query(
      `UPDATE ai_messages m
       SET status = 'failed',
           failure_code = 'stale_timeout',
           completed_at = now()
       FROM ai_sessions s
       WHERE m.session_id = s.id
         AND m.org_id = s.org_id
         AND m.org_id = $1
         AND s.user_id = $2
         AND m.role = 'assistant'
         AND m.status = 'pending'
         AND m.created_at < now() - ($3::int * interval '1 second')`,
      [params.orgId, params.userId, params.staleAfterSeconds],
    );
    return res.rowCount ?? 0;
  },

  async getBudgetAndRateCounts(
    client: PoolClient,
    params: { orgId: string; userId: string },
  ): Promise<{ pendingCount: number; lastMinuteCount: number; dailyOrgTokens: number }> {
    const userRes = await client.query<{ pending_count: string; last_minute_count: string }>(
      `SELECT
         COUNT(*) FILTER (WHERE m.status = 'pending')::text AS pending_count,
         COUNT(*) FILTER (WHERE m.created_at >= now() - interval '1 minute')::text AS last_minute_count
       FROM ai_messages m
       JOIN ai_sessions s ON s.id = m.session_id AND s.org_id = m.org_id
       WHERE m.org_id = $1
         AND s.user_id = $2
         AND m.role = 'assistant'`,
      [params.orgId, params.userId],
    );

    const orgRes = await client.query<{ daily_tokens: string }>(
      `SELECT COALESCE(SUM(COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)), 0)::text AS daily_tokens
       FROM ai_messages
       WHERE org_id = $1
         AND created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`,
      [params.orgId],
    );

    return {
      pendingCount: Number(userRes.rows[0]?.pending_count ?? '0'),
      lastMinuteCount: Number(userRes.rows[0]?.last_minute_count ?? '0'),
      dailyOrgTokens: Number(orgRes.rows[0]?.daily_tokens ?? '0'),
    };
  },

  async findMessageById(
    client: PoolClient,
    params: { orgId: string; messageId: string },
  ): Promise<AiMessageRow | null> {
    const res = await client.query<AiMessageRow>(
      `SELECT id, org_id, session_id, role, status, content, structured, model, prompt_version,
              input_tokens, output_tokens, latency_ms, failure_code, created_at, completed_at
       FROM ai_messages
       WHERE id = $1 AND org_id = $2
       LIMIT 1`,
      [params.messageId, params.orgId],
    );
    return res.rows[0] ?? null;
  },

  async getValidToolCallIdsForMessage(
    client: PoolClient,
    params: { orgId: string; messageId: string },
  ): Promise<Set<string>> {
    const res = await client.query<{ id: string }>(
      `SELECT id
       FROM ai_tool_calls
       WHERE org_id = $1 AND message_id = $2 AND status = 'ok'`,
      [params.orgId, params.messageId],
    );
    return new Set(res.rows.map((r) => r.id));
  },

  async listUserExceptionMessages(
    client: PoolClient,
    params: {
      orgId: string;
      exceptionId: string;
      userId: string;
      limit: number;
      cursor?: { createdAt: string; id: string } | null;
    },
  ): Promise<{
    sessionId: string | null;
    rows: Array<AiMessageRow & { cursor_created_at: string }>;
  }> {
    const sessionRes = await client.query<{ id: string }>(
      `SELECT id FROM ai_sessions
       WHERE org_id = $1 AND exception_id = $2 AND user_id = $3
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
      [params.orgId, params.exceptionId, params.userId],
    );
    const sessionId = sessionRes.rows[0]?.id ?? null;

    if (params.cursor) {
      const res = await client.query<AiMessageRow & { cursor_created_at: string }>(
        `SELECT m.id, m.org_id, m.session_id, m.role, m.status, m.content, m.structured,
                m.model, m.prompt_version, m.input_tokens, m.output_tokens, m.latency_ms,
                m.failure_code, m.created_at, m.completed_at,
                to_char(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_created_at
         FROM ai_messages m
         JOIN ai_sessions s ON s.id = m.session_id AND s.org_id = m.org_id
         WHERE m.org_id = $1
           AND s.exception_id = $2
           AND s.user_id = $3
           AND (m.created_at, m.id) > ($4::timestamptz, $5::uuid)
         ORDER BY m.created_at ASC, m.id ASC
         LIMIT $6`,
        [
          params.orgId,
          params.exceptionId,
          params.userId,
          params.cursor.createdAt,
          params.cursor.id,
          params.limit + 1,
        ],
      );
      return { sessionId, rows: res.rows };
    }

    const res = await client.query<AiMessageRow & { cursor_created_at: string }>(
      `SELECT m.id, m.org_id, m.session_id, m.role, m.status, m.content, m.structured,
              m.model, m.prompt_version, m.input_tokens, m.output_tokens, m.latency_ms,
              m.failure_code, m.created_at, m.completed_at,
              to_char(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_created_at
       FROM ai_messages m
       JOIN ai_sessions s ON s.id = m.session_id AND s.org_id = m.org_id
       WHERE m.org_id = $1
         AND s.exception_id = $2
         AND s.user_id = $3
       ORDER BY m.created_at ASC, m.id ASC
       LIMIT $4`,
      [params.orgId, params.exceptionId, params.userId, params.limit + 1],
    );
    return { sessionId, rows: res.rows };
  },
};

