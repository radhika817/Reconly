import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

export interface GenEnvOptions {
  outPath?: string;
  examplePath?: string;
  origin?: string;
  force?: boolean;
}

export interface GenEnvResult {
  outPath: string;
  origin: string;
  publicHost: string;
  httpOnly: boolean;
  variableNames: string[];
}

export function validateWebOrigin(rawOrigin: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawOrigin);
  } catch {
    throw new Error(`Invalid --origin URL: ${rawOrigin}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`--origin must use http:// or https:// (got ${parsed.protocol})`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('--origin must not include credentials');
  }
  if (parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('--origin must be a bare origin without path, query, or hash');
  }
  return parsed;
}

function setEnvLine(lines: string[], key: string, value: string): void {
  const prefix = `${key}=`;
  const idx = lines.findIndex((line) => line.startsWith(prefix));
  if (idx >= 0) {
    lines[idx] = `${prefix}${value}`;
  } else {
    lines.push(`${prefix}${value}`);
  }
}

export function generateProdEnv(options: GenEnvOptions = {}): GenEnvResult {
  const examplePath = options.examplePath ?? path.join(REPO_ROOT, '.env.prod.example');
  const outPath = options.outPath ?? path.join(REPO_ROOT, '.env.prod');
  const rawOrigin = options.origin ?? 'https://localhost:8443';
  const force = options.force ?? false;

  const originUrl = validateWebOrigin(rawOrigin);
  const normalizedOrigin = originUrl.origin;
  const publicHost = originUrl.hostname;
  const httpOnly = originUrl.protocol === 'http:';

  if (existsSync(outPath) && !force) {
    throw new Error(
      `Refusing to overwrite existing ${outPath}. Pass --force to replace it.`,
    );
  }

  const template = readFileSync(examplePath, 'utf8');
  const lines = template.split(/\r?\n/);

  const postgresPassword = randomBytes(24).toString('base64url');
  const appDbPassword = randomBytes(24).toString('base64url');
  const aiTokenSecret = randomBytes(48).toString('base64url');

  setEnvLine(lines, 'PUBLIC_HOST', publicHost);
  setEnvLine(lines, 'HTTP_ONLY', httpOnly ? 'true' : 'false');
  setEnvLine(lines, 'WEB_ORIGIN', normalizedOrigin);
  if (originUrl.port) {
    setEnvLine(lines, httpOnly ? 'HTTP_PORT' : 'HTTPS_PORT', originUrl.port);
  }
  setEnvLine(lines, 'POSTGRES_PASSWORD', postgresPassword);
  setEnvLine(
    lines,
    'MIGRATION_DATABASE_URL',
    `postgresql://reconly:${postgresPassword}@postgres:5432/reconly`,
  );
  setEnvLine(lines, 'APP_DB_PASSWORD', appDbPassword);
  setEnvLine(
    lines,
    'DATABASE_URL',
    `postgresql://reconly_app:${appDbPassword}@postgres:5432/reconly`,
  );
  setEnvLine(lines, 'AI_TOKEN_SECRET', aiTokenSecret);

  const content = `${lines.join('\n').replace(/\n+$/, '')}\n`;
  writeFileSync(outPath, content, { encoding: 'utf8', mode: 0o600 });
  chmodSync(outPath, 0o600);

  const variableNames = lines
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#') && l.includes('='))
    .map((l) => l.slice(0, l.indexOf('=')));

  return {
    outPath,
    origin: normalizedOrigin,
    publicHost,
    httpOnly,
    variableNames,
  };
}

function parseCliArgs(argv: string[]): GenEnvOptions {
  const opts: GenEnvOptions = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--force') {
      opts.force = true;
    } else if (arg === '--origin' && argv[i + 1]) {
      opts.origin = argv[++i];
    } else if (arg === '--out' && argv[i + 1]) {
      opts.outPath = path.resolve(argv[++i]!);
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: tsx scripts/deploy/gen-env.ts [--origin https://localhost:8443] [--out .env.prod] [--force]');
      process.exit(0);
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = generateProdEnv(parseCliArgs(process.argv.slice(2)));
    console.log(`Generated ${result.outPath} (mode 0600) for origin ${result.origin}`);
    console.log(`Variables written (${result.variableNames.length}): ${result.variableNames.join(', ')}`);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}

