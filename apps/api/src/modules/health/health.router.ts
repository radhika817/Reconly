import { healthResponseSchema, type HealthResponse } from '@reconly/shared';
import { Router } from 'express';
import type { DbHealthCheck } from '../../db/pool.js';

export function createHealthRouter(deps: { checkDb: DbHealthCheck; version: string }): Router {
  const router = Router();

  router.get('/', async (req, res) => {
    let dbUp = false;
    try {
      dbUp = await deps.checkDb();
    } catch {
      dbUp = false;
    }

    if (!dbUp) {
      req.log.warn('Database health check failed');
    }

    const payload: HealthResponse = healthResponseSchema.parse({
      status: dbUp ? 'ok' : 'degraded',
      service: 'api',
      version: deps.version,
      checks: {
        database: dbUp ? 'up' : 'down',
      },
    });

    res.status(dbUp ? 200 : 503).json(payload);
  });

  return router;
}

