import { clsx } from 'clsx';

export type StatusVariant = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

export interface StatusDotProps {
  variant?: StatusVariant;
  className?: string;
}

const dotColors: Record<StatusVariant, string> = {
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
  info: 'bg-info',
  neutral: 'bg-neutral',
};

export function StatusDot({ variant = 'neutral', className }: StatusDotProps) {
  return (
    <span
      aria-hidden="true"
      className={clsx('inline-block h-1.5 w-1.5 shrink-0 rounded-full', dotColors[variant], className)}
    />
  );
}

