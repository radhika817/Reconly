import { clsx } from 'clsx';
import type { ReactNode } from 'react';

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
  headingLevel?: 2 | 3 | 4;
  className?: string;
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  headingLevel = 2,
  className,
}: EmptyStateProps) {
  const HeadingTag = `h${headingLevel}` as const;

  return (
    <div
      className={clsx(
        'flex flex-col items-center justify-center rounded-[var(--radius-lg)] border border-border bg-surface px-6 py-12 text-center',
        className,
      )}
    >
      {icon && (
        <div className="mb-3 flex h-9 w-9 items-center justify-center rounded-[var(--radius-md)] border border-border bg-surface-subtle text-text-secondary">
          {icon}
        </div>
      )}
      <HeadingTag className="text-[14px] font-semibold text-text-primary">{title}</HeadingTag>
      <p className="mt-1 max-w-md text-[13px] leading-5 text-text-secondary">{description}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

