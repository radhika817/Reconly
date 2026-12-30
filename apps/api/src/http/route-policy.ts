import type { Action } from '@reconly/shared';
import type { Express } from 'express';

export type RouteCategory = 'public' | 'session_only' | 'org_scoped' | 'ai_tool';
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface RoutePolicyEntry {
  method: HttpMethod;
  path: string;
  category: RouteCategory;
  permission?: Action;
  csrfExempt?: boolean;
}

export interface EnumeratedExpressRoute {
  method: string;
  path: string;
  middlewares: Array<{ name: string; requiredPermission?: string }>;
}

/**
 * Central route policy table. Every Express route registered by createApp MUST
 * appear here, and every org_scoped route's middleware stack and RBAC matrix
 * entry is verified against this table.
 */
export const ROUTE_POLICY: readonly RoutePolicyEntry[] = [
  // Public
  { method: 'GET', path: '/api/v1/health', category: 'public' },
  { method: 'POST', path: '/api/v1/auth/login', category: 'public', csrfExempt: true },

  // Session-only
  { method: 'POST', path: '/api/v1/auth/logout', category: 'session_only' },
  { method: 'GET', path: '/api/v1/me', category: 'session_only' },

  // Org-scoped
  { method: 'GET', path: '/api/v1/orgs/:orgId', category: 'org_scoped', permission: 'data.view' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/audit-events', category: 'org_scoped', permission: 'audit.view' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/jobs', category: 'org_scoped', permission: 'data.view' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/jobs/:jobId', category: 'org_scoped', permission: 'data.view' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/sources', category: 'org_scoped', permission: 'data.view' },
  { method: 'POST', path: '/api/v1/orgs/:orgId/sources', category: 'org_scoped', permission: 'mappings.edit' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/sources/:sourceId/mapping-profiles', category: 'org_scoped', permission: 'data.view' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/sources/:sourceId/mapping-profiles/:profileId', category: 'org_scoped', permission: 'data.view' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/imports', category: 'org_scoped', permission: 'data.view' },
  { method: 'POST', path: '/api/v1/orgs/:orgId/imports', category: 'org_scoped', permission: 'imports.upload_commit' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/imports/:id', category: 'org_scoped', permission: 'data.view' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/imports/:id/preview', category: 'org_scoped', permission: 'data.view' },
  { method: 'POST', path: '/api/v1/orgs/:orgId/imports/:id/preview', category: 'org_scoped', permission: 'imports.upload_commit' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/imports/:id/mapping', category: 'org_scoped', permission: 'data.view' },
  { method: 'POST', path: '/api/v1/orgs/:orgId/imports/:id/mapping/check', category: 'org_scoped', permission: 'mappings.edit' },
  { method: 'PUT', path: '/api/v1/orgs/:orgId/imports/:id/mapping', category: 'org_scoped', permission: 'mappings.edit' },
  { method: 'POST', path: '/api/v1/orgs/:orgId/imports/:id/validate', category: 'org_scoped', permission: 'imports.upload_commit' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/imports/:id/validation', category: 'org_scoped', permission: 'data.view' },
  { method: 'POST', path: '/api/v1/orgs/:orgId/imports/:id/commit', category: 'org_scoped', permission: 'imports.upload_commit' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/rule-sets', category: 'org_scoped', permission: 'data.view' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/rule-sets/active', category: 'org_scoped', permission: 'data.view' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/rule-sets/:id', category: 'org_scoped', permission: 'data.view' },
  { method: 'POST', path: '/api/v1/orgs/:orgId/rule-sets', category: 'org_scoped', permission: 'rules.manage' },
  { method: 'POST', path: '/api/v1/orgs/:orgId/rule-sets/:id/activate', category: 'org_scoped', permission: 'rules.manage' },
  { method: 'POST', path: '/api/v1/orgs/:orgId/recon-runs', category: 'org_scoped', permission: 'recon.run' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/recon-runs', category: 'org_scoped', permission: 'data.view' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/recon-runs/:id', category: 'org_scoped', permission: 'data.view' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/recon-runs/:id/groups', category: 'org_scoped', permission: 'data.view' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/exceptions', category: 'org_scoped', permission: 'data.view' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/exceptions/summary', category: 'org_scoped', permission: 'data.view' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/assignees', category: 'org_scoped', permission: 'data.view' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/exceptions/:id', category: 'org_scoped', permission: 'data.view' },
  { method: 'POST', path: '/api/v1/orgs/:orgId/exceptions/:id/assign', category: 'org_scoped', permission: 'exceptions.work' },
  { method: 'POST', path: '/api/v1/orgs/:orgId/exceptions/:id/start', category: 'org_scoped', permission: 'exceptions.work' },
  { method: 'POST', path: '/api/v1/orgs/:orgId/exceptions/:id/notes', category: 'org_scoped', permission: 'exceptions.work' },
  { method: 'POST', path: '/api/v1/orgs/:orgId/exceptions/:id/propose', category: 'org_scoped', permission: 'exceptions.work' },
  { method: 'POST', path: '/api/v1/orgs/:orgId/exceptions/:id/approve', category: 'org_scoped', permission: 'exceptions.decide' },
  { method: 'POST', path: '/api/v1/orgs/:orgId/exceptions/:id/reject', category: 'org_scoped', permission: 'exceptions.decide' },
  { method: 'POST', path: '/api/v1/orgs/:orgId/exceptions/:id/reopen', category: 'org_scoped', permission: 'exceptions.work' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/exceptions/:exceptionId/ai/messages', category: 'org_scoped', permission: 'ai.use' },
  { method: 'POST', path: '/api/v1/orgs/:orgId/exceptions/:exceptionId/ai/messages', category: 'org_scoped', permission: 'ai.use' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/dashboard/summary', category: 'org_scoped', permission: 'data.view' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/dashboard/trends', category: 'org_scoped', permission: 'data.view' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/transactions', category: 'org_scoped', permission: 'data.view' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/transactions/:id', category: 'org_scoped', permission: 'data.view' },
  { method: 'POST', path: '/api/v1/orgs/:orgId/exports', category: 'org_scoped', permission: 'exports.create' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/exports', category: 'org_scoped', permission: 'exports.create' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/exports/:id', category: 'org_scoped', permission: 'exports.create' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/exports/:id/download', category: 'org_scoped', permission: 'exports.create' },

  // AI tools (scoped bearer token)
  { method: 'GET', path: '/api/v1/orgs/:orgId/ai-tools/exceptions/:exceptionId', category: 'ai_tool' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/ai-tools/exceptions/:exceptionId/transactions', category: 'ai_tool' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/ai-tools/exceptions/:exceptionId/rule-explanation', category: 'ai_tool' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/ai-tools/runs/:runId/summary', category: 'ai_tool' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/ai-tools/transactions/search', category: 'ai_tool' },
  { method: 'GET', path: '/api/v1/orgs/:orgId/ai-tools/imports/:batchId/summary', category: 'ai_tool' },
];

export function normalizeRoutePath(pathStr: string): string {
  return pathStr.replace(/:[A-Za-z0-9_]+/g, ':param');
}

export function enumerateExpressRoutesWithStacks(app: Express): EnumeratedExpressRoute[] {
  const routes: EnumeratedExpressRoute[] = [];

  function extractPrefix(regexp: RegExp): string {
    const src = regexp.source;
    if (src === '^\\/?$' || src === '^\\/?(?=\\/|$)') return '';
    return src
      .replace(/^\^/, '')
      .replace(/\\\/\?\(\?=\\\/\|\$\)$/, '')
      .replace(/\\\//g, '/')
      .replace(/\(\?:\/\(\[\^\/\]\+\?\)\)/g, '/:param')
      .replace(/\(\?:\(\[\^\/\]\+\?\)\)/g, ':param');
  }

  function walk(
    stack: unknown[],
    prefix: string,
    inherited: Array<{ name: string; requiredPermission?: string }>,
  ): void {
    const current = [...inherited];
    const scopedByRegexp = new Map<string, Array<{ name: string; requiredPermission?: string }>>();
    for (const rawLayer of stack) {
      const layer = rawLayer as {
        route?: {
          path: string | string[];
          methods: Record<string, boolean>;
          stack?: Array<{ name?: string; handle?: { name?: string; requiredPermission?: string } }>;
        };
        name?: string;
        handle?: { stack?: unknown[]; name?: string; requiredPermission?: string };
        regexp?: RegExp;
      };
      if (layer.route) {
        const routeMws = (layer.route.stack ?? []).map((s) => ({
          name: s.handle?.name || s.name || 'anon',
          requiredPermission: s.handle?.requiredPermission,
        }));
        const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
        for (const p of paths) {
          const full = `${prefix}${p === '/' ? '' : p}` || '/';
          for (const [m, enabled] of Object.entries(layer.route.methods)) {
            if (enabled) {
              routes.push({
                method: m.toUpperCase(),
                path: full,
                middlewares: [...current, ...routeMws],
              });
            }
          }
        }
      } else if (layer.name === 'router' && layer.handle?.stack && layer.regexp) {
        const nextPrefix = `${prefix}${extractPrefix(layer.regexp)}`;
        const scopedMws = scopedByRegexp.get(layer.regexp.source) ?? [];
        walk(layer.handle.stack, nextPrefix, [...current, ...scopedMws]);
      } else if (layer.handle) {
        const mw = {
          name: layer.handle.name || layer.name || 'anon',
          requiredPermission: layer.handle.requiredPermission,
        };
        const src = layer.regexp?.source;
        if (!src || src === '^\\/?$' || src === '^\\/?(?=\\/|$)') {
          current.push(mw);
        } else {
          const list = scopedByRegexp.get(src) ?? [];
          list.push(mw);
          scopedByRegexp.set(src, list);
        }
      }
    }
  }

  const rootRouter = (app as unknown as { _router?: { stack?: unknown[] } })._router;
  if (rootRouter?.stack) {
    walk(rootRouter.stack, '', []);
  }
  return routes;
}
