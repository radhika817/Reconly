import { clsx } from 'clsx';
import type { ReactNode } from 'react';
import { StatusDot, type StatusVariant } from './StatusDot';

export type BadgeVariant = StatusVariant;

export interface BadgeProps {
  variant?: BadgeVariant;
  dot?: boolean;
  children: ReactNode;
  className?: string;
}

const badgeStyles: Record<BadgeVariant, string> = {
  success: 'bg-success-bg text-success',
  warning: 'bg-warning-bg text-text-primary',
  danger: 'bg-danger-bg text-danger',
  info: 'bg-info-bg text-info',
  neutral: 'bg-neutral-bg text-neutral',
};

export function Badge({ variant = 'neutral', dot = true, children, className }: BadgeProps) {
  return (
    <span
      className={clsx(
        'inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] px-2 py-0.5 text-[12px] font-medium leading-4 whitespace-nowrap',
        badgeStyles[variant],
        className,
      )}
    >
      {dot && <StatusDot variant={variant} />}
      {children}
    </span>
  );
}

