import type { Pool } from 'pg';

export type AuthEventType =
  | 'login_success'
  | 'login_failure'
  | 'logout'
  | 'lockout'
  | 'session_expired';

export interface UserAuthRecord {
  id: string;
  email: string;
  displayName: string;
  passwordHash: string | null;
  isActive: boolean;
}

export interface SessionRecord {
  id: string;
  userId: string;
  csrfToken: string;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
  userEmail: string;
  userDisplayName: string;
  userIsActive: boolean;
}

export const authRepo = {
  async findUserByEmail(pool: Pool, email: string): Promise<UserAuthRecord | null> {
    const normalized = email.trim().toLowerCase();
    const res = await pool.query<{
      id: string;
      email: string;
      display_name: string;
      password_hash: string | null;
      is_active: boolean;
    }>(
      `SELECT id, email, display_name, password_hash, is_active
       FROM users
       WHERE email = $1`,
      [normalized],
    );

    const row = res.rows[0];
    if (!row) {
      return null;
    }

    return {
      id: row.id,
      email: row.email,
      displayName: row.display_name,
      passwordHash: row.password_hash,
      isActive: row.is_active,
    };
  },

  async updateUserPasswordHash(pool: Pool, userId: string, passwordHash: string): Promise<void> {
    await pool.query('UPDATE users SET password_hash = $1 WHERE id = $2', [passwordHash, userId]);
  },

  async createSession(
    pool: Pool,
    params: {
      userId: string;
      tokenHash: string;
      csrfToken: string;
      now: Date;
      expiresAt: Date;
      ip: string | null;
      userAgent: string | null;
    },
  ): Promise<{ id: string }> {
    const res = await pool.query<{ id: string }>(
      `INSERT INTO sessions (user_id, token_hash, csrf_token, created_at, last_seen_at, expires_at, ip, user_agent)
       VALUES ($1, $2, $3, $4, $4, $5, $6, $7)
       RETURNING id`,
      [
        params.userId,
        params.tokenHash,
        params.csrfToken,
        params.now,
        params.expiresAt,
        params.ip,
        params.userAgent,
      ],
    );
    const row = res.rows[0];
    if (!row) {
      throw new Error('Failed to create session');
    }
    return row;
  },

  async findSessionByTokenHash(pool: Pool, tokenHash: string): Promise<SessionRecord | null> {
    const res = await pool.query<{
      id: string;
      user_id: string;
      csrf_token: string;
      created_at: Date;
      last_seen_at: Date;
      expires_at: Date;
      revoked_at: Date | null;
      user_email: string;
      user_display_name: string;
      user_is_active: boolean;
    }>(
      `SELECT s.id, s.user_id, s.csrf_token, s.created_at, s.last_seen_at, s.expires_at, s.revoked_at,
              u.email AS user_email, u.display_name AS user_display_name, u.is_active AS user_is_active
       FROM sessions s
       INNER JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1`,
      [tokenHash],
    );

    const row = res.rows[0];
    if (!row) {
      return null;
    }

    return {
      id: row.id,
      userId: row.user_id,
      csrfToken: row.csrf_token,
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      userEmail: row.user_email,
      userDisplayName: row.user_display_name,
      userIsActive: row.user_is_active,
    };
  },

  async touchSession(pool: Pool, sessionId: string, now: Date): Promise<void> {
    await pool.query('UPDATE sessions SET last_seen_at = $1 WHERE id = $2', [now, sessionId]);
  },

  async revokeSession(pool: Pool, sessionId: string, now: Date): Promise<void> {
    await pool.query(
      'UPDATE sessions SET revoked_at = $1 WHERE id = $2 AND revoked_at IS NULL',
      [now, sessionId],
    );
  },

  async revokeSessionByTokenHash(pool: Pool, tokenHash: string, now: Date): Promise<void> {
    await pool.query(
      'UPDATE sessions SET revoked_at = $1 WHERE token_hash = $2 AND revoked_at IS NULL',
      [now, tokenHash],
    );
  },

  async revokeAllUserSessions(pool: Pool, userId: string, now: Date): Promise<void> {
    await pool.query(
      'UPDATE sessions SET revoked_at = $1 WHERE user_id = $2 AND revoked_at IS NULL',
      [now, userId],
    );
  },

  async insertAuthEvent(
    pool: Pool,
    event: {
      eventType: AuthEventType;
      userId?: string | null;
      emailHash?: string | null;
      ip?: string | null;
      requestId?: string | null;
      reason?: string | null;
    },
  ): Promise<void> {
    await pool.query(
      `INSERT INTO auth_events (event_type, user_id, email_hash, ip, request_id, reason)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        event.eventType,
        event.userId ?? null,
        event.emailHash ?? null,
        event.ip ?? null,
        event.requestId ?? null,
        event.reason ?? null,
      ],
    );
  },

  async countRecentLoginFailures(pool: Pool, emailHash: string, since: Date): Promise<number> {
    const res = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM auth_events
       WHERE email_hash = $1
         AND event_type = 'login_failure'
         AND occurred_at >= $2`,
      [emailHash, since],
    );
    return Number(res.rows[0]?.count ?? '0');
  },
};

