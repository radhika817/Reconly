import type { Role } from '@reconly/shared';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, type ReactNode } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { queryKeys } from '../../lib/queryKeys';
import { useAuth, type AuthMembership } from '../auth/AuthProvider';
import { setLastOrgId } from '../auth/returnTo';

interface OrgContextValue {
  orgId: string;
  orgName: string;
  role: Role;
  memberships: AuthMembership[];
  switchOrg: (targetOrgId: string) => void;
}

const OrgContext = createContext<OrgContextValue | null>(null);

const ORG_SECTIONS = [
  'overview',
  'imports',
  'transactions',
  'reconciliation',
  'exceptions',
  'reports',
  'rules',
  'audit',
] as const;

export function extractOrgSection(pathname: string): string {
  const parts = pathname.split('/').filter(Boolean);
  // Expect /orgs/:orgId/:section
  if (parts[0] === 'orgs' && parts[2] && (ORG_SECTIONS as readonly string[]).includes(parts[2])) {
    return parts[2];
  }
  return 'overview';
}

export function OrgProvider({
  membership,
  children,
}: {
  membership: AuthMembership;
  children: ReactNode;
}) {
  const { memberships } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    setLastOrgId(membership.orgId);
  }, [membership.orgId]);

  const switchOrg = useCallback(
    (targetOrgId: string) => {
      if (targetOrgId === membership.orgId) {
        return;
      }
      const section = extractOrgSection(location.pathname);
      setLastOrgId(targetOrgId);
      queryClient.removeQueries({ queryKey: queryKeys.orgPrefix });
      navigate(`/orgs/${targetOrgId}/${section}`);
    },
    [location.pathname, membership.orgId, navigate, queryClient],
  );

  const value = useMemo<OrgContextValue>(
    () => ({
      orgId: membership.orgId,
      orgName: membership.orgName,
      role: membership.role,
      memberships,
      switchOrg,
    }),
    [membership.orgId, membership.orgName, membership.role, memberships, switchOrg],
  );

  return <OrgContext.Provider value={value}>{children}</OrgContext.Provider>;
}

export function useOrg(): OrgContextValue {
  const ctx = useContext(OrgContext);
  if (!ctx) {
    throw new Error('useOrg must be used within OrgProvider');
  }
  return ctx;
}

export function useCurrentOrgMembership(): AuthMembership | null {
  const { orgId } = useParams<{ orgId: string }>();
  const { memberships } = useAuth();
  if (!orgId) {
    return null;
  }
  return memberships.find((m) => m.orgId === orgId) ?? null;
}

