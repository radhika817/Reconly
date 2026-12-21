import * as DropdownMenuPrimitive from '@radix-ui/react-dropdown-menu';
import { clsx } from 'clsx';
import { Check } from 'lucide-react';
import type { ReactNode } from 'react';

export interface DropdownMenuItem {
  label: string;
  description?: string;
  checked?: boolean;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
}

export interface DropdownMenuProps {
  trigger: ReactNode;
  items: DropdownMenuItem[];
  align?: 'start' | 'end';
  contentClassName?: string;
}

export function DropdownMenu({
  trigger,
  items,
  align = 'end',
  contentClassName,
}: DropdownMenuProps) {
  return (
    <DropdownMenuPrimitive.Root>
      <DropdownMenuPrimitive.Trigger asChild>{trigger}</DropdownMenuPrimitive.Trigger>
      <DropdownMenuPrimitive.Portal>
        <DropdownMenuPrimitive.Content
          align={align}
          sideOffset={6}
          className={clsx(
            'z-50 min-w-[168px] rounded-[var(--radius-md)] border border-border bg-surface p-1 shadow-[var(--shadow-popover)]',
            contentClassName,
          )}
        >
          {items.map((item) => (
            <DropdownMenuPrimitive.Item
              key={`${item.label}-${item.description ?? ''}`}
              disabled={item.disabled}
              onSelect={item.onSelect}
              className={clsx(
                'flex cursor-pointer select-none items-center justify-between gap-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-[13px] outline-none transition-colors duration-150',
                'data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50',
                item.danger
                  ? 'text-danger data-[highlighted]:bg-danger-bg'
                  : 'text-text-primary data-[highlighted]:bg-surface-subtle',
              )}
            >
              <div className="min-w-0">
                <div className="truncate font-medium">{item.label}</div>
                {item.description && (
                  <div className="truncate text-[11px] text-text-tertiary">{item.description}</div>
                )}
              </div>
              {item.checked !== undefined && (
                <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                  {item.checked && (
                    <Check className="h-3.5 w-3.5 text-accent" strokeWidth={1.75} aria-hidden="true" />
                  )}
                </span>
              )}
            </DropdownMenuPrimitive.Item>
          ))}
        </DropdownMenuPrimitive.Content>
      </DropdownMenuPrimitive.Portal>
    </DropdownMenuPrimitive.Root>
  );
}
