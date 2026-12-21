import { z } from 'zod';
import { roleSchema } from './tenancy.js';

export const organizationSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  defaultCurrency: z.string().length(3),
  timezone: z.string().min(1),
  createdAt: z.string(),
});

export type Organization = z.infer<typeof organizationSchema>;

export const orgCurrentResponseSchema = z.object({
  organization: organizationSchema,
  role: roleSchema,
});

export type OrgCurrentResponse = z.infer<typeof orgCurrentResponseSchema>;

export const auditEventSchema = z.object({
  id: z.string().uuid(),
  orgId: z.string().uuid(),
  actorId: z.string().uuid().nullable(),
  actorEmail: z.string().email().nullable(),
  actorDisplayName: z.string().nullable(),
  action: z.string(),
  entityType: z.string(),
  entityId: z.string(),
  before: z.record(z.unknown()).nullable(),
  after: z.record(z.unknown()).nullable(),
  requestId: z.string(),
  createdAt: z.string(),
});

export type AuditEvent = z.infer<typeof auditEventSchema>;

export const auditEventsResponseSchema = z.object({
  items: z.array(auditEventSchema),
  nextCursor: z.string().nullable(),
});

export type AuditEventsResponse = z.infer<typeof auditEventsResponseSchema>;

