import { clsx } from 'clsx';
import { X } from 'lucide-react';
import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { IconButton } from './IconButton';
import { StatusDot, type StatusVariant } from './StatusDot';

export interface ToastMessage {
  id: string;
  title: string;
  description?: string;
  variant?: StatusVariant;
}

interface ToastContextValue {
  toast: (msg: Omit<ToastMessage, 'id'>) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastMessage[]>([]);

  const dismiss = useCallback((id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const toast = useCallback(
    (msg: Omit<ToastMessage, 'id'>) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setItems((prev) => [...prev, { ...msg, id }]);
      setTimeout(() => {
        dismiss(id);
      }, 4000);
    },
    [dismiss],
  );

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      <div
        aria-live="polite"
        aria-atomic="false"
        className="fixed bottom-4 right-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2"
      >
        {items.map((item) => (
          <div
            key={item.id}
            role="status"
            className={clsx(
              'flex items-start justify-between gap-3 rounded-[var(--radius-md)] border border-border bg-surface p-3 shadow-[var(--shadow-popover)]',
            )}
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <StatusDot variant={item.variant ?? 'info'} className="mt-1.5" />
              <div className="min-w-0">
                <p className="text-[13px] font-medium text-text-primary">{item.title}</p>
                {item.description && (
                  <p className="mt-0.5 text-[12px] text-text-secondary">{item.description}</p>
                )}
              </div>
            </div>
            <IconButton label="Dismiss notification" size="sm" onClick={() => dismiss(item.id)}>
              <X className="h-3.5 w-3.5" strokeWidth={1.5} />
            </IconButton>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast must be used within ToastProvider');
  }
  return ctx;
}

