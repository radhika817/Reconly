import { clsx } from 'clsx';
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { EmptyState } from './EmptyState';
import { Skeleton } from './Skeleton';

export interface DataTableColumn<T> {
  key: string;
  header: string;
  align?: 'left' | 'right';
  sortable?: boolean;
  width?: string;
  render: (row: T) => ReactNode;
}

export interface DataTableProps<T> {
  columns: DataTableColumn<T>[];
  data: T[];
  rowKey: (row: T) => string;
  loading?: boolean;
  loadingRows?: number;
  sortKey?: string;
  sortDirection?: 'asc' | 'desc';
  onSort?: (key: string) => void;
  emptyTitle?: string;
  emptyDescription?: string;
  onRowClick?: (row: T) => void;
  rowClassName?: (row: T) => string | undefined;
  ariaLabel?: string;
  className?: string;
}

export function DataTable<T>({
  columns,
  data,
  rowKey,
  loading = false,
  loadingRows = 5,
  sortKey,
  sortDirection,
  onSort,
  emptyTitle = 'No records found',
  emptyDescription = 'Adjust your filters or import new data to see records here.',
  onRowClick,
  rowClassName,
  ariaLabel = 'Data table',
  className,
}: DataTableProps<T>) {
  if (!loading && data.length === 0) {
    return <EmptyState title={emptyTitle} description={emptyDescription} className={className} />;
  }

  return (
    <div
      tabIndex={0}
      role="region"
      aria-label={ariaLabel}
      className={clsx(
        'w-full overflow-x-auto rounded-[var(--radius-lg)] border border-border bg-surface',
        className,
      )}
    >
      <table className="w-full border-collapse text-left text-[13px] leading-5">
        <thead className="sticky top-0 z-10 border-b border-border bg-surface-subtle">
          <tr>
            {columns.map((col) => {
              const isSorted = sortKey === col.key;
              return (
                <th
                  key={col.key}
                  scope="col"
                  style={col.width ? { width: col.width } : undefined}
                  className={clsx(
                    'px-4 py-2 text-[12px] font-medium text-text-secondary whitespace-nowrap',
                    col.align === 'right' && 'text-right tabular-nums',
                  )}
                >
                  {col.sortable && onSort ? (
                    <button
                      type="button"
                      onClick={() => onSort(col.key)}
                      className={clsx(
                        'inline-flex items-center gap-1 rounded-[var(--radius-sm)] hover:text-text-primary',
                        col.align === 'right' && 'flex-row-reverse',
                      )}
                    >
                      <span>{col.header}</span>
                      {isSorted ? (
                        sortDirection === 'asc' ? (
                          <ArrowUp className="h-3 w-3 text-accent" strokeWidth={1.5} />
                        ) : (
                          <ArrowDown className="h-3 w-3 text-accent" strokeWidth={1.5} />
                        )
                      ) : (
                        <ArrowUpDown className="h-3 w-3 text-text-tertiary" strokeWidth={1.5} />
                      )}
                    </button>
                  ) : (
                    col.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {loading
            ? Array.from({ length: loadingRows }).map((_, idx) => (
                <tr key={idx}>
                  {columns.map((col) => (
                    <td key={col.key} className="px-4 py-2.5">
                      <Skeleton className="h-4 w-full" />
                    </td>
                  ))}
                </tr>
              ))
            : data.map((row) => {
                const key = rowKey(row);
                return (
                  <tr
                    key={key}
                    data-row-key={key}
                    onClick={onRowClick ? () => onRowClick(row) : undefined}
                    className={clsx(
                      'transition-colors duration-150 ease-out hover:bg-surface-subtle/70',
                      onRowClick && 'cursor-pointer',
                      rowClassName?.(row),
                    )}
                  >
                    {columns.map((col) => (
                      <td
                        key={col.key}
                        className={clsx(
                          'px-4 py-2.5 text-text-primary',
                          col.align === 'right' && 'text-right tabular-nums',
                        )}
                      >
                        {col.render(row)}
                      </td>
                    ))}
                  </tr>
                );
              })}
        </tbody>
      </table>
    </div>
  );
}

