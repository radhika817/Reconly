import { can, type Action, type Role } from '@reconly/shared';
import { ShieldAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Button, EmptyState } from '../../components/ui';
import { useOrg } from '../orgs/OrgContext';

export const ACTION_DESCRIPTIONS: Record<Action, string> = {
  'imports.upload_commit': 'Upload, map, validate, and commit CSV imports',
  'mappings.edit': 'Create and update column mapping profiles',
  'recon.run': 'Start deterministic reconciliation runs',
  'rules.manage': 'Create and activate reconciliation rule sets',
  'data.view': 'View transactions, runs, and exceptions',
  'exceptions.work': 'Assign, comment on, and propose exception resolutions',
  'exceptions.decide': 'Approve or reject proposed exception resolutions',
  'ai.use': 'Use the read-only AI investigation assistant',
  'exports.create': 'Generate and download reconciliation exports',
  'audit.view': 'View the organization audit log',
  'users.manage': 'Manage organization users and roles',
};

export function usePermission(action: Action): boolean {
  const { role } = useOrg();
  return can(role, action);
}

export interface CanProps {
  action: Action;
  children: ReactNode;
  fallback?: ReactNode;
}

export function Can({ action, children, fallback = null }: CanProps) {
  const allowed = usePermission(action);
  return allowed ? <>{children}</> : <>{fallback}</>;
}

export function formatRoleLabel(role: Role): string {
  return role.charAt(0).toUpperCase() + role.slice(1);
}

export interface NoAccessStateProps {
  action: Action;
  code?: string;
  requestId?: string;
}

export function NoAccessState({ action, code, requestId }: NoAccessStateProps) {
  const { orgId, role } = useOrg();
  const capability = ACTION_DESCRIPTIONS[action];

  return (
    <EmptyState
      icon={<ShieldAlert className="h-4 w-4" strokeWidth={1.5} />}
      title="You don't have access to this page"
      description={`Your current role (${formatRoleLabel(role)}) does not include permission to ${capability.toLowerCase()}.`}
      action={
        <div className="flex flex-col items-center gap-3">
          {(code || requestId) && (
            <p className="font-mono text-[11px] text-text-tertiary">
              {code ? `Code: ${code}` : ''}
              {code && requestId ? ' · ' : ''}
              {requestId ? `Request ID: ${requestId}` : ''}
            </p>
          )}
          <Link to={`/orgs/${orgId}/overview`}>
            <Button variant="secondary" size="sm">
              Back to Overview
            </Button>
          </Link>
        </div>
      }
    />
  );
}

