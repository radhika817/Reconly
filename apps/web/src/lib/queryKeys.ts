export const queryKeys = {
  me: ['auth', 'me'] as const,
  health: ['health'] as const,
  orgPrefix: ['org'] as const,
  orgRoot: (orgId: string) => ['org', orgId] as const,
  orgDetail: (orgId: string) => ['org', orgId, 'detail'] as const,
  auditEvents: (orgId: string) => ['org', orgId, 'audit-events'] as const,
  sources: (orgId: string) => ['org', orgId, 'sources'] as const,
  imports: (orgId: string, filters?: { status?: string; sourceId?: string }) =>
    ['org', orgId, 'imports', filters ?? {}] as const,
  importDetail: (orgId: string, importId: string) =>
    ['org', orgId, 'imports', importId] as const,
  importPreview: (orgId: string, importId: string) =>
    ['org', orgId, 'imports', importId, 'preview'] as const,
  importMapping: (orgId: string, importId: string) =>
    ['org', orgId, 'imports', importId, 'mapping'] as const,
  job: (orgId: string, jobId: string) => ['org', orgId, 'jobs', jobId] as const,
  activeRuleSet: (orgId: string) => ['org', orgId, 'rule-sets', 'active'] as const,
  reconRuns: (orgId: string, filters?: { status?: string }) =>
    ['org', orgId, 'recon-runs', filters ?? {}] as const,
  reconRunDetail: (orgId: string, runId: string) =>
    ['org', orgId, 'recon-runs', runId] as const,
  reconRunGroups: (
    orgId: string,
    runId: string,
    filters?: { outcome?: string; stage?: string },
  ) => ['org', orgId, 'recon-runs', runId, 'groups', filters ?? {}] as const,
  exceptionsSummary: (orgId: string) => ['org', orgId, 'exceptions', 'summary'] as const,
  exceptions: (
    orgId: string,
    filters?: {
      status?: string;
      outcome?: string;
      severity?: string;
      assigneeId?: string;
      pending?: string;
      runId?: string;
    },
  ) => ['org', orgId, 'exceptions', 'list', filters ?? {}] as const,
  exceptionDetail: (orgId: string, exceptionId: string) =>
    ['org', orgId, 'exceptions', 'detail', exceptionId] as const,
  assignees: (orgId: string) => ['org', orgId, 'assignees'] as const,
};
