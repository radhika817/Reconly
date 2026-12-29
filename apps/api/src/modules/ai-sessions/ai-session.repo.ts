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
      latencyMs?: number;
    },
  ): Promise<boolean> {
    const res = await client.query(
      `UPDATE ai_messages
       SET status = 'failed',
           failure_code = $3,
           latency_ms = COALESCE($4, latency_ms),
           completed_at = now()
       WHERE id = $1 AND org_id = $2 AND role = 'assistant' AND status = 'pending'`,
      [params.messageId, params.orgId, params.failureCode, params.latencyMs ?? null],
    );
    return (res.rowCount ?? 0) > 0;
  },
};

