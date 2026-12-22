import { Building2, ChevronRight } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { ReconlyMark } from '../components/layout/ReconlyMark';
import { Button, EmptyState, Panel } from '../components/ui';
import { useAuth } from '../features/auth/AuthProvider';
import { formatRoleLabel } from '../features/auth/permissions';
import { setLastOrgId } from '../features/auth/returnTo';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

export function SelectOrganizationPage() {
  useDocumentTitle('Choose an organization');

  const { memberships, logout } = useAuth();
  const navigate = useNavigate();

  function handleSelect(orgId: string) {
    setLastOrgId(orgId);
    navigate(`/orgs/${orgId}/overview`);
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-bg-page px-4 py-10">
      <div className="w-full max-w-[360px]">
        <div className="mb-6 flex flex-col gap-2">
          <div className="flex items-center gap-2 text-[15px] font-semibold tracking-[-0.01em] text-text-primary">
            <ReconlyMark />
            <span>Reconly</span>
          </div>
          <h1 className="mt-2 text-[20px] font-semibold leading-7 tracking-[-0.01em] text-text-primary">
            Choose an organization
          </h1>
          <p className="text-[13px] leading-5 text-text-secondary">
            Select a workspace to continue.
          </p>
        </div>

        {memberships.length === 0 ? (
          <EmptyState
            icon={<Building2 className="h-4 w-4" strokeWidth={1.5} />}
            title="No organization memberships"
            description="Your account is not assigned to any organization yet."
            action={
              <Button variant="secondary" size="sm" onClick={() => void logout()}>
                Sign out
              </Button>
            }
          />
        ) : (
          <Panel noPadding className="p-1.5">
            <ul className="flex flex-col divide-y divide-border" role="list">
              {memberships.map((membership) => (
                <li key={membership.orgId}>
                  <button
                    type="button"
                    onClick={() => handleSelect(membership.orgId)}
                    className="flex w-full items-center justify-between gap-3 rounded-[var(--radius-md)] px-3 py-2.5 text-left transition-colors duration-150 ease-out hover:bg-surface-subtle focus-visible:outline-none"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-medium text-text-primary">
                        {membership.orgName}
                      </p>
                      <p className="text-[12px] text-text-tertiary">
                        {formatRoleLabel(membership.role)}
                      </p>
                    </div>
                    <ChevronRight
                      className="h-4 w-4 shrink-0 text-text-tertiary"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                  </button>
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </div>
    </main>
  );
}

