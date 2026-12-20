import { z } from 'zod';
import { roleSchema } from './tenancy.js';

export const loginRequestSchema = z.object({
  email: z.string().trim().min(1, 'Email is required').email('Invalid email address'),
  password: z.string().min(1, 'Password is required'),
});

export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const authUserSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  displayName: z.string(),
});

export const authMembershipSchema = z.object({
  orgId: z.string().uuid(),
  orgName: z.string(),
  role: roleSchema,
});

export const meResponseSchema = z.object({
  user: authUserSchema,
  memberships: z.array(authMembershipSchema),
  csrfToken: z.string().min(1),
});

export type MeResponse = z.infer<typeof meResponseSchema>;

export const loginResponseSchema = meResponseSchema;

export type LoginResponse = z.infer<typeof loginResponseSchema>;

export const fieldErrorSchema = z.object({
  field: z.string(),
  message: z.string(),
});

export const problemDetailsSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  detail: z.string(),
  code: z.string(),
  request_id: z.string(),
  errors: z.array(fieldErrorSchema).optional(),
});

export type ProblemDetails = z.infer<typeof problemDetailsSchema>;

