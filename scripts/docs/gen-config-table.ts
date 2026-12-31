import fs from 'node:fs';
import path from 'node:path';

export interface ConfigRow {
  component: 'API / Worker' | 'Web Dev' | 'AI Service';
  name: string;
  required: string;
  defaultVal: string;
  purpose: string;
}

const DESCRIPTIONS: Record<string, string> = {
  NODE_ENV: 'Runtime mode (`development`, `test`, `production`)',
  PORT: 'API HTTP listen port',
  DATABASE_URL: 'PostgreSQL connection string for `reconly_app`',
  DB_POOL_MAX: 'Maximum `pg.Pool` connections per process (`1..100`)',
  LOG_LEVEL: 'Pino log level',
  WEB_ORIGIN: 'Allowed browser origin for CORS and CSRF checks',
  SESSION_IDLE_MINUTES: 'Sliding session idle timeout in minutes',
  SESSION_ABSOLUTE_HOURS: 'Absolute session lifetime in hours',
  TRUST_PROXY: 'Express `trust proxy` setting behind reverse proxy',
  RATE_LIMIT_LOGIN_MAX: 'Max login requests per IP per 15 minutes',
  RATE_LIMIT_GENERAL_MAX: 'Max API requests per IP per minute',
  WORKER_CONCURRENCY: 'Worker concurrent job slots per queue',
  WORKER_SHUTDOWN_SECONDS: 'Graceful worker shutdown drain timeout',
  ENABLE_SYSTEM_TEST_JOBS: 'Enable `system.echo`/`system.fail` test jobs',
  STORAGE_DIR: 'Private local FileStore root directory',
  MAX_UPLOAD_BYTES: 'Maximum CSV upload size in bytes',
  MAX_UPLOAD_LINES_HARD: 'Hard line-count cap during streaming CSV upload',
  PREVIEW_MAX_BYTES: 'Maximum bytes read from file start for CSV preview',
  MAX_IMPORT_ROWS: 'Maximum rows allowed in whole-file validation/commit',
  EXPORT_TTL_HOURS: 'Export file retention lifetime in hours',
  EXPORT_MAX_ROWS: 'Maximum rows allowed in a single CSV export',
  AI_TOKEN_SECRET: 'HMAC-SHA256 secret (>=32 chars) for scoped AI tool tokens',
  AI_TOKEN_TTL_SECONDS: 'Scoped AI tool token lifetime in seconds',
  AI_MAX_TOOL_CALLS_PER_MESSAGE: 'Maximum AI tool calls per assistant message',
  AI_SERVICE_URL: 'Base URL of `services/ai-service` (optional)',
  AI_SERVICE_TIMEOUT_SECONDS: 'API timeout waiting for AI service response',
  AI_RATE_LIMIT_PER_USER_PER_MINUTE: 'Per-user AI message limit per minute',
  AI_DAILY_TOKEN_BUDGET_PER_ORG: 'Daily AI token budget per organization',
  AI_MAX_PENDING_PER_USER: 'Max concurrent pending AI messages per user',
  WEB_PORT: 'Vite dev server port (paired with `WEB_ORIGIN`)',
  API_PORT: 'API port targeted by Vite `/api` dev proxy',
  API_BASE_URL: 'Reconly API base URL called by `services/ai-service`',
  AI_PROVIDER: 'Model provider (`openai_compatible`, `demo`, `fake`, `anthropic`)',
  AI_BASE_URL: 'OpenAI-compatible `/v1` base URL (default Ollama)',
  AI_MODEL: 'Model identifier (required for `openai_compatible` and `anthropic`)',
  AI_API_KEY: 'Optional bearer key for `openai_compatible` endpoints',
  ANTHROPIC_API_KEY: 'API key when `AI_PROVIDER=anthropic` is explicitly enabled',
  AI_ALLOW_FAKE_PROVIDER: 'Gate allowing `fake` or `demo` AI providers',
  AI_MAX_TOOL_CALLS: 'AI service per-turn tool call cap',
  AI_TURN_TIMEOUT_SECONDS: 'AI service per-turn wall-clock timeout in seconds',
  AI_MAX_OUTPUT_TOKENS: 'Max completion tokens requested per model call',
  AI_MAX_TOOL_RESULT_CHARS: 'Max serialized chars per tool result sent to model',
};

export function parseApiEnvRows(envTsSource: string): ConfigRow[] {
  const rows: ConfigRow[] = [];
  const blockMatch = envTsSource.match(/export const envSchema = z\.object\(\{([\s\S]*?)\n\}\);/);
  if (!blockMatch) {
    throw new Error('Could not locate envSchema in apps/api/src/config/env.ts');
  }
  const body = blockMatch[1]!;
  const fieldRegex = /^\s{2}([A-Z][A-Z0-9_]+):\s*([\s\S]*?)(?=,\n\s{2}[A-Z][A-Z0-9_]+:|,\n\s*\}\);|$)/gm;

  let m: RegExpExecArray | null;
  while ((m = fieldRegex.exec(body)) !== null) {
    const name = m[1]!;
    const expr = m[2]!;
    const defMatch = expr.match(/\.default\(([^)]+)\)/);
    const isOptional = expr.includes('.optional()') || defMatch !== null;
    const defaultVal = defMatch ? `\`${defMatch[1]!.replace(/^['"]|['"]$/g, '')}\`` : '—';
    rows.push({
      component: 'API / Worker',
      name,
      required: isOptional ? 'Optional' : 'Required',
      defaultVal,
      purpose: DESCRIPTIONS[name] ?? 'API configuration variable',
    });
  }
  return rows;
}

export function generateConfigTable(rootDir: string): string {
  const envTs = fs.readFileSync(path.join(rootDir, 'apps/api/src/config/env.ts'), 'utf8');
  const apiRows = parseApiEnvRows(envTs);

  const extraRows: ConfigRow[] = [
    { component: 'Web Dev', name: 'WEB_PORT', required: 'Optional', defaultVal: '`5173`', purpose: DESCRIPTIONS['WEB_PORT']! },
    { component: 'Web Dev', name: 'API_PORT', required: 'Optional', defaultVal: '`4000`', purpose: DESCRIPTIONS['API_PORT']! },
    { component: 'AI Service', name: 'API_BASE_URL', required: 'Optional', defaultVal: '`http://localhost:4000`', purpose: DESCRIPTIONS['API_BASE_URL']! },
    { component: 'AI Service', name: 'AI_PROVIDER', required: 'Optional', defaultVal: '`openai_compatible`', purpose: DESCRIPTIONS['AI_PROVIDER']! },
    { component: 'AI Service', name: 'AI_BASE_URL', required: 'Optional', defaultVal: '`http://localhost:11434/v1`', purpose: DESCRIPTIONS['AI_BASE_URL']! },
    { component: 'AI Service', name: 'AI_MODEL', required: 'Conditional', defaultVal: '—', purpose: DESCRIPTIONS['AI_MODEL']! },
    { component: 'AI Service', name: 'AI_API_KEY', required: 'Optional', defaultVal: '—', purpose: DESCRIPTIONS['AI_API_KEY']! },
    { component: 'AI Service', name: 'ANTHROPIC_API_KEY', required: 'Conditional', defaultVal: '—', purpose: DESCRIPTIONS['ANTHROPIC_API_KEY']! },
    { component: 'AI Service', name: 'AI_ALLOW_FAKE_PROVIDER', required: 'Optional', defaultVal: '`false`', purpose: DESCRIPTIONS['AI_ALLOW_FAKE_PROVIDER']! },
    { component: 'AI Service', name: 'AI_MAX_TOOL_CALLS', required: 'Optional', defaultVal: '`8`', purpose: DESCRIPTIONS['AI_MAX_TOOL_CALLS']! },
    { component: 'AI Service', name: 'AI_TURN_TIMEOUT_SECONDS', required: 'Optional', defaultVal: '`30`', purpose: DESCRIPTIONS['AI_TURN_TIMEOUT_SECONDS']! },
    { component: 'AI Service', name: 'AI_MAX_OUTPUT_TOKENS', required: 'Optional', defaultVal: '`2000`', purpose: DESCRIPTIONS['AI_MAX_OUTPUT_TOKENS']! },
    { component: 'AI Service', name: 'AI_MAX_TOOL_RESULT_CHARS', required: 'Optional', defaultVal: '`20000`', purpose: DESCRIPTIONS['AI_MAX_TOOL_RESULT_CHARS']! },
  ];

  const allRows = [...apiRows, ...extraRows];
  const lines = [
    '| Component | Variable | Requirement | Default | Purpose |',
    '| --- | --- | --- | --- | --- |',
    ...allRows.map(
      (r) => `| ${r.component} | \`${r.name}\` | ${r.required} | ${r.defaultVal} | ${r.purpose} |`,
    ),
  ];
  return lines.join('\n');
}

