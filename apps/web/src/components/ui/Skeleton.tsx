import { clsx } from 'clsx';

export interface SkeletonProps {
  className?: string;
}

export function Skeleton({ className }: SkeletonProps) {
  return (
    <div
      aria-hidden="true"
      className={clsx('animate-pulse rounded-[var(--radius-sm)] bg-surface-subtle', className)}
    />
  );
}

