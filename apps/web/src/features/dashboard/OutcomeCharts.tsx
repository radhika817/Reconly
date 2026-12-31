import { integerPercent } from '../recon/evidence';

export interface DistributionSegment {
  key: string;
  label: string;
  count: number;
  color: string;
}

export function MatchRateDonut({
  matchedCount,
  totalGroups,
  totalTransactions,
}: {
  matchedCount: number;
  totalGroups: number;
  totalTransactions: number;
}) {
  const pct = integerPercent(matchedCount, totalGroups);
  const radius = 30;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference - (pct / 100) * circumference;
  const unmatchedCount = Math.max(0, totalGroups - matchedCount);

  return (
    <div className="flex flex-wrap items-center justify-between gap-4 rounded-[var(--radius-md)] border border-border bg-bg-page px-4 py-3">
      <div className="flex items-center gap-4">
        <div className="relative flex h-[76px] w-[76px] shrink-0 items-center justify-center">
          <svg
            viewBox="0 0 76 76"
            className="h-[76px] w-[76px] -rotate-90"
            role="img"
            aria-label={`Match rate ${pct} percent: ${matchedCount} of ${totalGroups} groups matched`}
          >
            <circle
              cx="38"
              cy="38"
              r={radius}
              fill="none"
              stroke="var(--color-border)"
              strokeWidth="7"
            />
            <circle
              cx="38"
              cy="38"
              r={radius}
              fill="none"
              stroke="var(--color-accent)"
              strokeWidth="7"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={strokeDashoffset}
            />
          </svg>
          <span className="absolute text-[14px] font-semibold tabular-nums text-text-primary">
            {pct}%
          </span>
        </div>

        <div>
          <div className="text-[12px] font-medium text-text-secondary">Match rate</div>
          <div className="mt-0.5 text-[14px] font-semibold tabular-nums text-text-primary">
            {matchedCount} matched{' '}
            <span className="font-normal text-text-secondary">of {totalGroups} groups</span>
          </div>
          <div className="mt-0.5 text-[12px] tabular-nums text-text-secondary">
            {unmatchedCount} requiring attention · {totalTransactions} transactions
          </div>
        </div>
      </div>
    </div>
  );
}

export function SegmentedDistributionBar({
  segments,
  total,
  ariaLabel,
}: {
  segments: DistributionSegment[];
  total: number;
  ariaLabel: string;
}) {
  if (total <= 0) {
    return (
      <div
        aria-label={ariaLabel}
        className="h-2.5 w-full overflow-hidden rounded-full bg-surface-subtle"
      />
    );
  }

  let cursor = 0;
  const width = 400;
  const rects = segments
    .filter((s) => s.count > 0)
    .map((s) => {
      const segW = Math.max(2, (s.count / total) * width);
      const x = cursor;
      cursor += segW;
      return { ...s, x, w: segW };
    });

  return (
    <svg
      viewBox={`0 0 ${width} 10`}
      preserveAspectRatio="none"
      role="img"
      aria-label={ariaLabel}
      className="h-2.5 w-full overflow-hidden rounded-full bg-surface-subtle"
    >
      {rects.map((r) => (
        <rect key={r.key} x={r.x} y={0} width={r.w} height={10} fill={r.color} />
      ))}
    </svg>
  );
}

