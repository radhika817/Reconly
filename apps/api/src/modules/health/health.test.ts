import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../http/app.js';

describe('GET /api/v1/health & error handling', () => {
  it('returns 200 and status ok when database is up', async () => {
    const app = createApp({ checkDb: async () => true });

    const res = await request(app).get('/api/v1/health');

    expect(res.status).toBe(200);
    expect(res.headers['x-request-id']).toBeTruthy();
    expect(res.body).toEqual({
      status: 'ok',
      service: 'api',
      version: '0.1.0',
      checks: {
        database: 'up',
      },
    });
  });

  it('returns 503 and status degraded when database check returns false', async () => {
    const app = createApp({ checkDb: async () => false });

    const res = await request(app).get('/api/v1/health');

    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      status: 'degraded',
      service: 'api',
      version: '0.1.0',
      checks: {
        database: 'down',
      },
    });
  });

  it('returns 503 and status degraded when database check throws', async () => {
    const app = createApp({
      checkDb: async () => {
        throw new Error('ECONNREFUSED');
      },
    });

    const res = await request(app).get('/api/v1/health');

    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      status: 'degraded',
      service: 'api',
      version: '0.1.0',
      checks: {
        database: 'down',
      },
    });
  });

  it('returns application/problem+json with request_id for unknown routes', async () => {
    const app = createApp({ checkDb: async () => true });

    const res = await request(app)
      .get('/api/v1/does-not-exist')
      .set('X-Request-Id', 'req-test-123');

    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.headers['x-request-id']).toBe('req-test-123');
    expect(res.body).toEqual({
      type: 'https://reconly.dev/problems/not_found',
      title: 'Not Found',
      status: 404,
      detail: 'Route GET /api/v1/does-not-exist not found',
      code: 'not_found',
      request_id: 'req-test-123',
    });
  });
});

