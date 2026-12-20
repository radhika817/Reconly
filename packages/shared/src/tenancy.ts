import { z } from 'zod';

export const ROLES = ['admin', 'analyst', 'reviewer', 'auditor'] as const;

export type Role = (typeof ROLES)[number];

export const roleSchema = z.enum(ROLES);

export const tenantContextSchema = z.object({
  userId: z.string().uuid(),
  orgId: z.string().uuid(),
  role: roleSchema,
});

export type TenantContext = z.infer<typeof tenantContextSchema>;

