import { clsx } from 'clsx';

export interface SpinnerProps {
  size?: 'sm' | 'md';
  className?: string;
  label?: string;
}

export function Spinner({ size = 'sm', className, label = 'Loading' }: SpinnerProps) {
  return (
    <span
      role="status"
      aria-label={label}
      className={clsx(
        'inline-block animate-spin rounded-full border-2 border-current border-t-transparent',
        size === 'sm' ? 'h-3.5 w-3.5' : 'h-5 w-5',
        className,
      )}
    />
  );
}

