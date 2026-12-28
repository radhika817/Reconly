import { clsx } from 'clsx';
import type { ReactNode } from 'react';

export interface PageHeaderProps {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  sticky?: boolean;
  className?: string;
}

export function PageHeader({
  title,
  description,
  actions,
  sticky = false,
  className,
}: PageHeaderProps) {
  return (
    <header
      className={clsx(
        'flex flex-wrap items-start justify-between gap-4 border-b border-border bg-bg-page pb-4',
        sticky && 'sticky top-0 z-10 pt-2',
        className,
      )}
    >
      <div className="min-w-0">
        <h1 className="text-[20px] font-semibold leading-7 tracking-[-0.01em] text-text-primary">
          {title}
        </h1>
        {description && <p className="mt-1 text-[14px] text-text-secondary">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </header>
  );
}

