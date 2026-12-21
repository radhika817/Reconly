export const queryKeys = {
  me: ['auth', 'me'] as const,
  health: ['health'] as const,
  orgPrefix: ['org'] as const,
  orgRoot: (orgId: string) => ['org', orgId] as const,
  orgDetail: (orgId: string) => ['org', orgId, 'detail'] as const,
  auditEvents: (orgId: string) => ['org', orgId, 'audit-events'] as const,
};

