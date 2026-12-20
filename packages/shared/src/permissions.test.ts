import { describe, expect, it } from 'vitest';
import { ACTIONS, can, type Action } from './permissions.js';
import { ROLES, type Role } from './tenancy.js';

const EXPECTED_MATRIX: Record<Action, Record<Role, boolean>> = {
  'imports.upload_commit': { admin: true, analyst: true, reviewer: false, auditor: false },
  'mappings.edit': { admin: true, analyst: true, reviewer: false, auditor: false },
  'recon.run': { admin: true, analyst: true, reviewer: false, auditor: false },
  'rules.manage': { admin: true, analyst: false, reviewer: false, auditor: false },
  'data.view': { admin: true, analyst: true, reviewer: true, auditor: true },
  'exceptions.work': { admin: true, analyst: true, reviewer: false, auditor: false },
  'exceptions.decide': { admin: false, analyst: false, reviewer: true, auditor: false },
  'ai.use': { admin: true, analyst: true, reviewer: true, auditor: false },
  'exports.create': { admin: true, analyst: true, reviewer: true, auditor: true },
  'audit.view': { admin: true, analyst: false, reviewer: false, auditor: true },
  'users.manage': { admin: true, analyst: false, reviewer: false, auditor: false },
};

describe('can(role, action) permission matrix', () => {
  it('enforces every role x action combination explicitly', () => {
    for (const action of ACTIONS) {
      for (const role of ROLES) {
        expect(can(role, action), `Expected can(${role}, ${action})`).toBe(
          EXPECTED_MATRIX[action][role],
        );
      }
    }
  });

  it('prevents admins from approving or rejecting exceptions (four-eyes separation)', () => {
    expect(can('admin', 'exceptions.decide')).toBe(false);
    expect(can('reviewer', 'exceptions.decide')).toBe(true);
  });
});

