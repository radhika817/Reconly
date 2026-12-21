import type { ReactNode } from 'react';
import { EmptyState, PageHeader } from '../components/ui';
import { useOrg } from '../features/orgs/OrgContext';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

export interface PhasePlaceholderPageProps {
  title: string;
  description: string;
  phaseLabel: string;
  emptyDescription: string;
  icon: ReactNode;
}

export function PhasePlaceholderPage({
  title,
  description,
  phaseLabel,
  emptyDescription,
  icon,
}: PhasePlaceholderPageProps) {
  const { orgName } = useOrg();
  useDocumentTitle(title, orgName);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={title} description={description} />
      <EmptyState icon={icon} title={phaseLabel} description={emptyDescription} />
    </div>
  );
}
