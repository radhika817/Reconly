import { clsx } from 'clsx';
import { forwardRef, type ButtonHTMLAttributes } from 'react';

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  size?: 'sm' | 'md';
  variant?: 'ghost' | 'secondary';
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(
  ({ label, size = 'md', variant = 'ghost', className, children, type = 'button', ...props }, ref) => {
    return (
      <button
        ref={ref}
        type={type}
        aria-label={label}
        title={label}
        className={clsx(
          'inline-flex items-center justify-center rounded-[var(--radius-md)] transition-colors duration-150 ease-out',
          'disabled:cursor-not-allowed disabled:opacity-50',
          size === 'sm' ? 'h-7 w-7' : 'h-8 w-8',
          variant === 'secondary'
            ? 'border border-border bg-surface text-text-secondary hover:border-border-strong hover:bg-surface-subtle hover:text-text-primary'
            : 'border border-transparent bg-transparent text-text-secondary hover:bg-surface-subtle hover:text-text-primary',
          className,
        )}
        {...props}
      >
        {children}
      </button>
    );
  },
);

IconButton.displayName = 'IconButton';

