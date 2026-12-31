import { ROUTE_POLICY, type RoutePolicyEntry } from '../../apps/api/src/http/route-policy.js';

function getArea(entry: RoutePolicyEntry): string {
  if (entry.category === 'public' || entry.category === 'session_only') return 'Auth & Health';
  if (entry.category === 'ai_tool') return 'AI Tools (Internal Scoped Bearer)';
  const p = entry.path;
  if (p.includes('/ai/messages')) return 'AI Assistant Chat';
  if (p.includes('/audit-events')) return 'Audit Log';
  if (p.includes('/jobs')) return 'Background Jobs';
  if (p.includes('/sources') || p.includes('/mapping-profiles')) return 'Data Sources & Mapping Profiles';
  if (p.includes('/imports')) return 'CSV Imports';
  if (p.includes('/rule-sets')) return 'Reconciliation Rule Sets';
  if (p.includes('/recon-runs')) return 'Reconciliation Runs';
  if (p.includes('/exceptions') || p.endsWith('/assignees')) return 'Exceptions & Workflow';
  if (p.includes('/dashboard')) return 'Dashboard';
  if (p.includes('/transactions')) return 'Transaction Explorer';
  if (p.includes('/exports')) return 'CSV Exports';
  return 'Organizations';
}

function getPreconditions(entry: RoutePolicyEntry): string {
  const notes: string[] = [];
  if (entry.category === 'org_scoped' && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(entry.method)) {
    notes.push('CSRF');
  }
  if (entry.category === 'session_only' && entry.method === 'POST') {
    notes.push('CSRF');
  }
  if (
    entry.method === 'POST' &&
    (entry.path.endsWith('/validate') ||
      entry.path.endsWith('/commit') ||
      entry.path.endsWith('/recon-runs') ||
      entry.path.endsWith('/exports') ||
      /\/exceptions\/:id\/(assign|start|notes|propose|approve|reject|reopen)$/.test(entry.path))
  ) {
    notes.push('`Idempotency-Key`');
  }
  if (
    (entry.method === 'PUT' && entry.path.endsWith('/mapping')) ||
    (entry.method === 'POST' && entry.path.endsWith('/commit')) ||
    /\/exceptions\/:id\/(assign|start|notes|propose|approve|reject|reopen)$/.test(entry.path)
  ) {
    notes.push('`If-Match`');
  }
  return notes.length > 0 ? notes.join(', ') : '—';
}

export function generateApiDoc(policy: readonly RoutePolicyEntry[] = ROUTE_POLICY): string {
  const byArea = new Map<string, RoutePolicyEntry[]>();
  for (const entry of policy) {
    const area = getArea(entry);
    const list = byArea.get(area) ?? [];
    list.push(entry);
    byArea.set(area, list);
  }

  const lines: string[] = [
    '# Reconly API Reference',
    '',
    'This document is generated from [`apps/api/src/http/route-policy.ts`](../apps/api/src/http/route-policy.ts) via `npm run docs:generate` and verified by `npm run docs:check`.',
    '',
    `- **Total classified routes:** ${policy.length}`,
    '- **Error format:** RFC 9457 `application/problem+json` (`{ type, title, status, detail, code, request_id, errors? }`)',
    '- **Tenant isolation rule:** Non-members and invalid `:orgId` parameters receive `404 not_found` (never `403`).',
    '',
    '## Endpoints by Area',
    '',
  ];

  for (const [area, entries] of byArea.entries()) {
    lines.push(`### ${area}`);
    lines.push('');
    lines.push('| Method | Path | Category | Required Permission | Headers / Preconditions |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const e of entries) {
      const perm = e.permission ? `\`${e.permission}\`` : '—';
      lines.push(
        `| \`${e.method}\` | \`${e.path}\` | \`${e.category}\` | ${perm} | ${getPreconditions(e)} |`,
      );
    }
    lines.push('');
  }

  lines.push('## Standard Problem Codes');
  lines.push('');
  lines.push('| HTTP | Code | Meaning |');
  lines.push('| ---: | --- | --- |');
  lines.push('| `400` | `invalid_json` | Malformed JSON request body |');
  lines.push('| `401` | `unauthenticated` | Missing, expired, or invalid session/bearer token |');
  lines.push('| `403` | `forbidden` / `csrf_failed` / `four_eyes_violation` | Missing permission, missing/invalid CSRF token, or same-user four-eyes violation |');
  lines.push('| `404` | `not_found` | Resource or organization not found (or non-member) |');
  lines.push('| `409` | `version_conflict` / `import_state_invalid` / `message_not_pending` | Stale `If-Match` version or invalid state transition |');
  lines.push('| `410` | `export_expired` | Export download past `expires_at` |');
  lines.push('| `413` | `payload_too_large` | JSON (>100 KiB) or upload (> `MAX_UPLOAD_BYTES`) exceeded |');
  lines.push('| `415` | `unsupported_file_type` | Binary/NUL-byte upload rejected |');
  lines.push('| `422` | `validation_failed` / `idempotency_key_reuse` | Schema validation or idempotency payload mismatch |');
  lines.push('| `428` | `precondition_required` | Missing `If-Match` header on optimistic-locked endpoint |');
  lines.push('| `429` | `too_many_attempts` / `tool_budget_exceeded` | Rate limit, lockout, or AI budget exceeded |');
  lines.push('| `503` | `ai_unavailable` / `database_unavailable` | AI service or database unreachable |');
  lines.push('');

  return `${lines.join('\n')}\n`;
}

