import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiFetch, setCsrfToken, setUnauthorizedHandler } from './api';

describe('apiFetch', () => {
  afterEach(() => {
    setCsrfToken(null);
    setUnauthorizedHandler(null);
    vi.restoreAllMocks();
  });

  it('attaches X-CSRF-Token on POST and not on GET', async () => {
    setCsrfToken('csrf-secret-123');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, { status: 204 }),
    );

    await apiFetch('/me', { method: 'GET' });
    const getCallHeaders = fetchSpy.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(getCallHeaders['X-CSRF-Token']).toBeUndefined();

    await apiFetch('/auth/logout', { method: 'POST' });
    const postCallHeaders = fetchSpy.mock.calls[1]?.[1]?.headers as Record<string, string>;
    expect(postCallHeaders['X-CSRF-Token']).toBe('csrf-secret-123');
    expect(fetchSpy.mock.calls[1]?.[1]?.credentials).toBe('same-origin');
  });

  it('parses application/problem+json into ApiError and invokes unauthorizedHandler on 401', async () => {
    const onUnauthorized = vi.fn();
    setUnauthorizedHandler(onUnauthorized);

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          type: 'about:blank',
          title: 'Unauthorized',
          status: 401,
          detail: 'Session expired',
          code: 'session_expired',
          request_id: 'req-401-test',
        }),
        {
          status: 401,
          headers: {
            'Content-Type': 'application/problem+json',
            'Retry-After': '120',
          },
        },
      ),
    );

    await expect(apiFetch('/orgs/123/audit-events')).rejects.toMatchObject({
      name: 'ApiError',
      status: 401,
      code: 'session_expired',
      requestId: 'req-401-test',
      retryAfterSeconds: 120,
    });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);

    try {
      await apiFetch('/orgs/123/audit-events');
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
    }
  });
});

