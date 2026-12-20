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
            'h-8 w-full rounded-[var(--radius-sm)] border bg-surface px-2.5 text-[14px] text-text-primary',
            'placeholder:text-text-tertiary transition-colors duration-150 ease-out',
            'disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-text-tertiary',
            error
              ? 'border-danger focus:border-danger'
              : 'border-border hover:border-border-strong focus:border-accent',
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

