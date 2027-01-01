import { clsx } from 'clsx';
import { ChevronDown } from 'lucide-react';
import { forwardRef, useId, type SelectHTMLAttributes } from 'react';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label?: string;
  error?: string;
  options: SelectOption[];
}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(
  ({ label, error, options, id, className, ...props }, ref) => {
    const generatedId = useId();
    const selectId = id ?? generatedId;

    return (
      <div className="flex flex-col gap-1">
        {label && (
          <label htmlFor={selectId} className="text-[12px] font-medium text-text-secondary">
            {label}
          </label>
        )}
        <div className="relative">
          <select
            ref={ref}
            id={selectId}
            aria-invalid={error ? true : undefined}
            className={clsx(
              'h-8 w-full appearance-none rounded-[var(--radius-md)] border bg-surface pl-3 pr-8 text-[13px] font-normal leading-5 text-text-primary',
              'transition-colors duration-150 ease-out focus:outline-none focus:ring-2',
              'disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-text-tertiary',
              error
                ? 'border-danger focus:border-danger focus:ring-danger/20'
                : 'border-border-control hover:border-text-secondary focus:border-accent focus:ring-accent/20',
              className,
            )}
            {...props}
          >
            {options.map((opt) => (
              <option key={opt.value} value={opt.value} disabled={opt.disabled}>
                {opt.label}
              </option>
            ))}
          </select>
          <ChevronDown
            className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-tertiary"
            strokeWidth={1.5}
            aria-hidden="true"
          />
        </div>
        {error && <p className="text-[12px] text-danger">{error}</p>}
      </div>
    );
  },
);

Select.displayName = 'Select';
