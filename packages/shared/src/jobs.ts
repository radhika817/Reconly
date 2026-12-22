import { z } from 'zod';

export const JOB_STATUSES = [
  'queued',
  'running',
  'succeeded',
  'failed',
  'cancelled',
] as const;

export type JobStatus = (typeof JOB_STATUSES)[number];

export const jobStatusSchema = z.enum(JOB_STATUSES);

export const jobProgressSchema = z.object({
  done: z.number().int().nonnegative(),
  total: z.number().int().nonnegative().nullable(),
});

export const jobErrorSchema = z.object({
  code: z.string(),
  summary: z.string(),
});

export const jobResponseSchema = z.object({
  id: z.string().uuid(),
  type: z.string(),
  status: jobStatusSchema,
  progress: jobProgressSchema,
  error: jobErrorSchema.nullable(),
  result: z.record(z.unknown()).nullable(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
});

export type JobResponse = z.infer<typeof jobResponseSchema>;

export const jobsListResponseSchema = z.object({
  items: z.array(jobResponseSchema),
  nextCursor: z.string().nullable(),
});

export type JobsListResponse = z.infer<typeof jobsListResponseSchema>;

