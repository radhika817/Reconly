import { clsx } from 'clsx';
import { forwardRef, useId, type InputHTMLAttributes } from 'react';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
  hint?: string;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(
  ({ label, error, hint, id, className, ...props }, ref) => {
    const generatedId = useId();
    const inputId = id ?? generatedId;

    return (
      <div className="flex flex-col gap-1">
        {label && (
          <label htmlFor={inputId} className="text-[12px] font-medium text-text-secondary">
            {label}
          </label>
        )}
        <input
          ref={ref}
          id={inputId}
          aria-invalid={error ? true : undefined}
          className={clsx(
            'h-8 w-full rounded-[var(--radius-md)] border bg-surface px-3 text-[13px] leading-5 text-text-primary',
            'placeholder:text-text-tertiary transition-colors duration-150 ease-out focus:outline-none focus:ring-2',
            'disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-text-tertiary',
            error
              ? 'border-danger focus:border-danger focus:ring-danger/20'
              : 'border-border-control hover:border-text-secondary focus:border-accent focus:ring-accent/20',
            className,
          )}
          {...props}
        />
        {error && <p className="text-[12px] text-danger">{error}</p>}
        {!error && hint && <p className="text-[12px] text-text-tertiary">{hint}</p>}
      </div>
    );
  },
);

Input.displayName = 'Input';

