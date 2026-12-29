import 'dotenv/config';
import { Pool } from 'pg';
import { withTenant, withUser } from '../apps/api/src/db/tenant.js';
import {
  createAiSession,
  failAssistantMessage,
  mintToolToken,
  startAssistantMessage,
} from '../apps/api/src/modules/ai-tools/ai-session.service.js';

const TARGET_EXCEPTION_ID = 'cb597ba7-270d-41d5-8891-96a0cc86eef2';

function trimArraysTo3(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.slice(0, 3).map(trimArraysTo3);
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = trimArraysTo3(v);
    }
    return out;
  }
  return value;
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to run dev-ai-tools-demo in production');
  }

  const databaseUrl = process.env.DATABASE_URL;
  const aiSecret = process.env.AI_TOKEN_SECRET;
  const apiBaseUrl = (process.env.API_BASE_URL ?? 'http://localhost:4000').replace(/\/$/, '');
  const ttlSeconds = Number(process.env.AI_TOKEN_TTL_SECONDS ?? 300);

  if (!databaseUrl) throw new Error('DATABASE_URL is required');
  if (!aiSecret || aiSecret.length < 32) {
    throw new Error('AI_TOKEN_SECRET (min 32 chars) is required');
  }

  const pool = new Pool({ connectionString: databaseUrl });

  try {
    const userRes = await pool.query<{ id: string }>(
      `SELECT id FROM users WHERE email = 'analyst@acme.test' LIMIT 1`,
    );
    const userId = userRes.rows[0]?.id;
    if (!userId) {
      throw new Error('Seeded user analyst@acme.test not found; run npm run db:seed');
    }

    const membership = await withUser(pool, userId, async (client) => {
      const res = await client.query<{ org_id: string; role: 'analyst' }>(
        `SELECT m.org_id, m.role
         FROM memberships m
         JOIN organizations o ON o.id = m.org_id
         WHERE m.user_id = $1 AND o.name ILIKE '%Acme%'
         LIMIT 1`,
        [userId],
      );
      return res.rows[0] ?? null;
    });

    if (!membership) {
      throw new Error('Acme membership not found for analyst@acme.test');
    }

    const ctx = {
      orgId: membership.org_id,
      userId,
      role: membership.role,
    };

    const target = await withTenant(pool, ctx, async (client) => {
      const exact = await client.query<{
        id: string;
        last_run_id: string;
      }>(`SELECT id, last_run_id FROM exceptions WHERE id = $1 LIMIT 1`, [TARGET_EXCEPTION_ID]);
      if (exact.rows[0]) return exact.rows[0];

      const fallback = await client.query<{
        id: string;
        last_run_id: string;
      }>(
        `SELECT id, last_run_id FROM exceptions WHERE status = 'open' ORDER BY created_at DESC LIMIT 1`,
      );
      return fallback.rows[0] ?? null;
    });

    if (!target) {
      throw new Error('No open exception found in Acme org; run npm run demo:load first');
    }

    const batchId = await withTenant(pool, ctx, async (client) => {
      const res = await client.query<{ id: string }>(
        `SELECT id FROM import_batches WHERE status = 'committed' ORDER BY created_at DESC LIMIT 1`,
      );
      return res.rows[0]?.id ?? null;
    });

    if (!batchId) {
      throw new Error('No committed import batch found in Acme org');
    }

    const session = await createAiSession(pool, ctx, target.id, { requestId: 'dev-ai-demo' });
    const msg = await startAssistantMessage(
      pool,
      ctx,
      session.id,
      'Explain why this exception occurred and check related records.',
      { requestId: 'dev-ai-demo' },
    );
    const token = mintToolToken(
      {
        userId: ctx.userId,
        orgId: ctx.orgId,
        sessionId: session.id,
        messageId: msg.assistantMessageId,
        exceptionId: target.id,
      },
      aiSecret,
      ttlSeconds,
    );

    console.log(`Session: ${session.id}`);
    console.log(`Assistant message: ${msg.assistantMessageId}`);
    console.log(`Target exception: ${target.id}`);
    console.log(`Token prefix: ${token.slice(0, 8)}...`);

    const toolUrls = [
      { name: 'get_exception_details', url: `${apiBaseUrl}/api/v1/orgs/${ctx.orgId}/ai-tools/exceptions/${target.id}` },
      { name: 'get_related_transactions', url: `${apiBaseUrl}/api/v1/orgs/${ctx.orgId}/ai-tools/exceptions/${target.id}/transactions` },
      { name: 'get_matching_rule_explanation', url: `${apiBaseUrl}/api/v1/orgs/${ctx.orgId}/ai-tools/exceptions/${target.id}/rule-explanation` },
      { name: 'get_reconciliation_run_summary', url: `${apiBaseUrl}/api/v1/orgs/${ctx.orgId}/ai-tools/runs/${target.last_run_id}/summary` },
      { name: 'search_transactions', url: `${apiBaseUrl}/api/v1/orgs/${ctx.orgId}/ai-tools/transactions/search?limit=5` },
      { name: 'get_source_import_summary', url: `${apiBaseUrl}/api/v1/orgs/${ctx.orgId}/ai-tools/imports/${batchId}/summary` },
    ];

    try {
      for (const tool of toolUrls) {
        const res = await fetch(tool.url, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const body = await res.json();
        console.log(`\n=== ${tool.name} (HTTP ${res.status}) ===`);
        console.log(JSON.stringify(trimArraysTo3(body), null, 2));
      }

      const nonAiRes = await fetch(`${apiBaseUrl}/api/v1/orgs/${ctx.orgId}/exceptions`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const nonAiBody = await nonAiRes.json();
      console.log(`\n=== Non-AI route with scoped token (HTTP ${nonAiRes.status}) ===`);
      console.log(JSON.stringify(nonAiBody, null, 2));

      const loggedCalls = await withTenant(pool, ctx, async (client) => {
        const res = await client.query<{
          id: string;
          tool: string;
          status: string;
          error_code: string | null;
          latency_ms: number;
          result_summary: Record<string, unknown>;
        }>(
          `SELECT id, tool, status, error_code, latency_ms, result_summary
           FROM ai_tool_calls
           WHERE message_id = $1
           ORDER BY created_at ASC`,
          [msg.assistantMessageId],
        );
        return res.rows;
      });

      console.log('\n=== ai_tool_calls rows written ===');
      console.log(JSON.stringify(loggedCalls, null, 2));
    } finally {
      await failAssistantMessage(pool, ctx, {
        messageId: msg.assistantMessageId,
        failureCode: 'demo_completed',
      });
      console.log('\nMarked assistant message as failed (demo_completed) to keep dev data clean.');
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

