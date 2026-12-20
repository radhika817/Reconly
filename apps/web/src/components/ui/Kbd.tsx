import { clsx } from 'clsx';
import type { ReactNode } from 'react';

export interface KbdProps {
  children: ReactNode;
  className?: string;
}

export function Kbd({ children, className }: KbdProps) {
  return (
    <kbd
      className={clsx(
        'inline-flex h-5 items-center rounded-[var(--radius-sm)] border border-border bg-surface-subtle px-1.5 font-mono text-[11px] font-medium text-text-secondary',
        className,
      )}
    >
      {children}
    </kbd>
  );
}

