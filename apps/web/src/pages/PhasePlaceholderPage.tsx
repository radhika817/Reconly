import type { ReactNode } from 'react';
import { EmptyState, PageHeader } from '../components/ui';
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
  useDocumentTitle(title);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={title} description={description} />
      <EmptyState icon={icon} title={phaseLabel} description={emptyDescription} />
    </div>
  );
}

