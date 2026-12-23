import {
  mappingCheckSchema,
  type ImportPreview,
  type MappingCheck,
  type MappingProfile,
  type RowIssueCode,
} from '@reconly/shared';
import { normalizeRow, type OrgDefaults } from '../normalize/row.js';

export function runMappingCheck(
  profile: MappingProfile,
  preview: ImportPreview,
  orgDefaults: OrgDefaults,
): MappingCheck {
  const headerNames = preview.columns.map((c) => c.name);
  const issueCounts = new Map<RowIssueCode, number>();

  let ok = 0;
  let withWarnings = 0;
  let rejected = 0;

  const rows = preview.rows.map((rawRow, idx) => {
    const res = normalizeRow(profile, headerNames, rawRow, idx + 2, orgDefaults);
    if (res.normalized === null) {
      rejected += 1;
    } else if (res.issues.length > 0) {
      withWarnings += 1;
    } else {
      ok += 1;
    }

    for (const issue of res.issues) {
      issueCounts.set(issue.code, (issueCounts.get(issue.code) ?? 0) + 1);
    }

    return {
      recordNumber: idx + 2,
      normalized: res.normalized,
      issues: res.issues,
    };
  });

  const topIssueCodes = Array.from(issueCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 10)
    .map(([code, count]) => ({ code, count }));

  const total = preview.rows.length;

  return mappingCheckSchema.parse({
    rows,
    summary: {
      total,
      ok,
      withWarnings,
      rejected,
      topIssueCodes,
    },
    allPreviewRowsRejected: total > 0 && rejected === total,
  });
}

