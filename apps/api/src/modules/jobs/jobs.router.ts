import { jobResponseSchema, jobsListResponseSchema } from '@reconly/shared';
import { Router } from 'express';
import type { Pool } from 'pg';
import { AppError } from '../../http/errors.js';
import { getJob, listJobs } from './jobs.service.js';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createJobsRouter(deps: { pool: Pool }): Router {
  const router = Router();

  router.get('/', async (req, res, next) => {
    try {
      const tenant = req.tenant!;
      const status = typeof req.query.status === 'string' ? req.query.status : undefined;
      const type = typeof req.query.type === 'string' ? req.query.type : undefined;

      const data = await listJobs(deps.pool, tenant, {
        status,
        type,
        cursor: req.query.cursor,
        limit: req.query.limit,
      });

      res.status(200).json(jobsListResponseSchema.parse(data));
    } catch (err) {
      next(err);
    }
  });

  router.get('/:jobId', async (req, res, next) => {
    try {
      const tenant = req.tenant!;
      const jobId = req.params.jobId ?? '';
      if (!UUID_REGEX.test(jobId)) {
        throw new AppError({
          status: 404,
          code: 'not_found',
          title: 'Not Found',
          detail: 'Job not found',
        });
      }

      const job = await getJob(deps.pool, tenant, jobId);
      if (!job) {
        throw new AppError({
          status: 404,
          code: 'not_found',
          title: 'Not Found',
          detail: 'Job not found',
        });
      }

      res.status(200).json(jobResponseSchema.parse(job));
    } catch (err) {
      next(err);
    }
  });

  return router;
}

