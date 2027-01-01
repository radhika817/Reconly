import { clsx } from 'clsx';
import { forwardRef, useId, type TextareaHTMLAttributes } from 'react';

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: string;
  error?: string;
  hint?: string;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ label, error, hint, id, className, rows = 3, ...props }, ref) => {
    const generatedId = useId();
    const textareaId = id ?? generatedId;

    return (
      <div className="flex flex-col gap-1">
        {label && (
          <label htmlFor={textareaId} className="text-[12px] font-medium text-text-secondary">
            {label}
          </label>
        )}
        <textarea
          ref={ref}
          id={textareaId}
          rows={rows}
          aria-invalid={error ? true : undefined}
          className={clsx(
            'w-full rounded-[var(--radius-md)] border bg-surface px-3 py-2 text-[13px] leading-5 text-text-primary',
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

Textarea.displayName = 'Textarea';

