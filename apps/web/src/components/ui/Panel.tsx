import { clsx } from 'clsx';
import type { ReactNode } from 'react';

export interface PanelProps {
  title?: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  noPadding?: boolean;
}

export function Panel({
  title,
  description,
  actions,
  children,
  className,
  noPadding = false,
}: PanelProps) {
  const hasHeader = Boolean(title || description || actions);

  return (
    <section
      className={clsx(
        'min-w-0 rounded-[var(--radius-lg)] border border-border bg-surface',
        className,
      )}
    >
      {hasHeader && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
          <div className="min-w-0">
            {title && <h2 className="text-[14px] font-semibold text-text-primary">{title}</h2>}
            {description && (
              <p className="mt-0.5 text-[12px] text-text-secondary">{description}</p>
            )}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={noPadding ? undefined : 'p-4'}>{children}</div>
    </section>
  );
}

