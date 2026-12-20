import type { Role } from './tenancy.js';

export const ACTIONS = [
  'imports.upload_commit',
  'mappings.edit',
  'recon.run',
  'rules.manage',
  'data.view',
  'exceptions.work',
  'exceptions.decide',
  'ai.use',
  'exports.create',
  'audit.view',
  'users.manage',
] as const;

export type Action = (typeof ACTIONS)[number];

export const PERMISSION_MATRIX: Record<Action, readonly Role[]> = {
  'imports.upload_commit': ['admin', 'analyst'],
  'mappings.edit': ['admin', 'analyst'],
  'recon.run': ['admin', 'analyst'],
  'rules.manage': ['admin'],
  'data.view': ['admin', 'analyst', 'reviewer', 'auditor'],
  'exceptions.work': ['admin', 'analyst'],
  'exceptions.decide': ['reviewer'],
  'ai.use': ['admin', 'analyst', 'reviewer'],
  'exports.create': ['admin', 'analyst', 'reviewer', 'auditor'],
  'audit.view': ['admin', 'auditor'],
  'users.manage': ['admin'],
};

export function can(role: Role, action: Action): boolean {
  return PERMISSION_MATRIX[action].includes(role);
}

