import type { DashboardTrendsPoint } from '@reconly/shared';
import { useState } from 'react';
import { Button, Panel, Skeleton, StatusDot } from '../../components/ui';

export interface TrendChartPanelProps {
  points: DashboardTrendsPoint[];
  isLoading: boolean;
  isError: boolean;
  errorMessage?: string;
  onRetry: () => void;
}

export function TrendChartPanel({
  points,
  isLoading,
  isError,
  errorMessage,
  onRetry,
}: TrendChartPanelProps) {
  const [showTable, setShowTable] = useState(false);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  const activePoint =
    activeIdx !== null && points[activeIdx]
      ? points[activeIdx]!
      : points.length > 0
        ? points[points.length - 1]!
        : null;

  const width = 640;
  const height = 220;
  const padLeft = 44;
  const padRight = 20;
  const padTop = 18;
  const padBottom = 32;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const maxY = Math.max(
    1,
    ...points.map((p) => Math.max(p.matched, p.exceptionsOpened)),
  );

  const xFor = (i: number) => {
    if (points.length <= 1) return padLeft + plotW / 2;
    return padLeft + (i * plotW) / (points.length - 1);
  };

  const yFor = (val: number) => padTop + plotH - (val * plotH) / maxY;

  const matchedPath = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xFor(i).toFixed(1)} ${yFor(p.matched).toFixed(1)}`)
    .join(' ');

  const exceptionsPath = points
    .map(
      (p, i) =>
        `${i === 0 ? 'M' : 'L'} ${xFor(i).toFixed(1)} ${yFor(p.exceptionsOpened).toFixed(1)}`,
    )
    .join(' ');

  const matchedAreaPath =
    points.length > 0
      ? `${matchedPath} L ${xFor(points.length - 1).toFixed(1)} ${(padTop + plotH).toFixed(1)} L ${xFor(0).toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`
      : '';
  // Pick at most 5 evenly spaced x-axis labels to avoid label collisions.
  const labelIndices = new Set<number>();
  if (points.length > 0) {
    labelIndices.add(0);
    labelIndices.add(points.length - 1);
    if (points.length > 4) {
      labelIndices.add(Math.floor((points.length - 1) / 2));
    }
    if (points.length > 8) {
      labelIndices.add(Math.floor((points.length - 1) / 4));
      labelIndices.add(Math.floor(((points.length - 1) * 3) / 4));
    }
  }

  return (
    <Panel
      title="Reconciliation trends"
      description="Matched groups and exceptions opened across recent succeeded runs."
      actions={
        points.length > 0 ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => setShowTable((prev) => !prev)}
          >
            {showTable ? 'Show as chart' : 'Show as table'}
          </Button>
        ) : undefined
      }
    >
      {isLoading ? (
        <Skeleton className="h-[220px] w-full rounded-[var(--radius-md)]" />
      ) : isError ? (
        <div role="alert" className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <StatusDot variant="danger" />
            <span className="text-[13px] font-medium text-text-primary">
              Could not load trend data
            </span>
          </div>
          {errorMessage && <p className="text-[12px] text-text-secondary">{errorMessage}</p>}
          <div>
            <Button type="button" variant="secondary" size="sm" onClick={onRetry}>
              Retry
            </Button>
          </div>
        </div>
      ) : points.length === 0 ? (
        <p className="text-[13px] text-text-secondary">No trend points available yet.</p>
      ) : showTable ? (
        <div
          tabIndex={0}
          role="region"
          aria-label="Reconciliation trends data table"
          className="overflow-x-auto rounded-[var(--radius-md)] border border-border"
        >
          <table className="w-full border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-border bg-surface-subtle text-[12px] font-medium text-text-secondary">
                <th className="px-3 py-2">As-of date</th>
                <th className="px-3 py-2 text-right">Transactions</th>
                <th className="px-3 py-2 text-right">Matched groups</th>
                <th className="px-3 py-2 text-right">Exceptions opened</th>
              </tr>
            </thead>
            <tbody>
              {points.map((pt) => (
                <tr key={pt.runId} className="border-b border-border last:border-b-0">
                  <td className="px-3 py-2 tabular-nums text-text-primary">{pt.asOf}</td>
                  <td className="px-3 py-2 text-right tabular-nums text-text-secondary">
                    {pt.transactions}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums font-medium text-text-primary">
                    {pt.matched}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums text-text-primary">
                    {pt.exceptionsOpened}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {/* Legend & active point readout */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <div className="flex items-center gap-4">
              <span className="inline-flex items-center gap-1.5 text-text-secondary">
                <span
                  aria-hidden="true"
                  className="inline-block h-2 w-2 rounded-full bg-accent"
                />
                Matched groups
              </span>
              <span className="inline-flex items-center gap-1.5 text-text-secondary">
                <span
                  aria-hidden="true"
                  className="inline-block h-2 w-2 rounded-full bg-warning"
                />
                Exceptions opened
              </span>
            </div>
            {activePoint && (
              <div
                aria-live="polite"
                className="tabular-nums text-text-secondary"
              >
                <span className="font-medium text-text-primary">{activePoint.asOf}</span>
                {' · '}Matched: <span className="font-medium text-text-primary">{activePoint.matched}</span>
                {' · '}Exceptions:{' '}
                <span className="font-medium text-text-primary">
                  {activePoint.exceptionsOpened}
                </span>
              </div>
            )}
          </div>

          <svg
            viewBox={`0 0 ${width} ${height}`}
            role="group"
            aria-label={`Line chart of matched groups and exceptions opened across ${points.length} reconciliation runs`}
            className="w-full overflow-visible"
          >
            {matchedAreaPath && (
              <path d={matchedAreaPath} fill="var(--color-accent)" fillOpacity={0.08} />
            )}
            {/* Horizontal grid lines */}
            {[0, 0.5, 1].map((frac) => {
              const y = padTop + plotH * (1 - frac);
              const val = Math.round(maxY * frac);
              return (
                <g key={frac}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={width - padRight}
                    y2={y}
                    stroke="var(--color-border)"
                    strokeWidth={1}
                  />
                  <text
                    x={padLeft - 8}
                    y={y + 4}
                    textAnchor="end"
                    fontSize={11}
                    fill="var(--color-text-tertiary)"
                  >
                    {val}
                  </text>
                </g>
              );
            })}

            {/* Series lines */}
            {points.length > 1 && (
              <>
                <path
                  d={matchedPath}
                  fill="none"
                  stroke="var(--color-accent)"
                  strokeWidth={2}
                />
                <path
                  d={exceptionsPath}
                  fill="none"
                  stroke="var(--color-warning)"
                  strokeWidth={2}
                />
              </>
            )}

            {/* Interactive data points */}
            {points.map((pt, i) => {
              const cx = xFor(i);
              const cyMatched = yFor(pt.matched);
              const cyEx = yFor(pt.exceptionsOpened);
              const isSelected = activePoint?.runId === pt.runId;
              return (
                <g
                  key={pt.runId}
                  tabIndex={0}
                  role="button"
                  aria-label={`${pt.asOf}: ${pt.matched} matched groups, ${pt.exceptionsOpened} exceptions opened`}
                  onMouseEnter={() => setActiveIdx(i)}
                  onFocus={() => setActiveIdx(i)}
                  className="cursor-pointer outline-none"
                >
                  <circle
                    cx={cx}
                    cy={cyMatched}
                    r={isSelected ? 4.5 : 3}
                    fill="var(--color-accent)"
                    stroke="var(--color-surface)"
                    strokeWidth={1.5}
                  />
                  <circle
                    cx={cx}
                    cy={cyEx}
                    r={isSelected ? 4.5 : 3}
                    fill="var(--color-warning)"
                    stroke="var(--color-surface)"
                    strokeWidth={1.5}
                  />
                </g>
              );
            })}

            {/* X-axis labels */}
            {points.map((pt, i) => {
              if (!labelIndices.has(i)) return null;
              return (
                <text
                  key={`lbl-${pt.runId}`}
                  x={xFor(i)}
                  y={height - 8}
                  textAnchor={
                    points.length === 1
                      ? 'middle'
                      : i === 0
                        ? 'start'
                        : i === points.length - 1
                          ? 'end'
                          : 'middle'
                  }
                  fontSize={11}
                  fill="var(--color-text-tertiary)"
                >
                  {pt.asOf}
                </text>
              );
            })}
          </svg>

          {/* Visually hidden accessible data table fallback */}
          <div className="sr-only">
            <table>
              <caption>Reconciliation trends</caption>
              <thead>
                <tr>
                  <th>As-of date</th>
                  <th>Matched groups</th>
                  <th>Exceptions opened</th>
                </tr>
              </thead>
              <tbody>
                {points.map((pt) => (
                  <tr key={pt.runId}>
                    <td>{pt.asOf}</td>
                    <td>{pt.matched}</td>
                    <td>{pt.exceptionsOpened}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Panel>
  );
}

