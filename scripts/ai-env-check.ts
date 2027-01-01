import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const GEMINI_ENV_VARS = [
  'AI_PROVIDER',
  'AI_BASE_URL',
  'AI_MODEL',
  'AI_API_KEY',
  'AI_ALLOW_REMOTE_PROVIDER',
  'AI_MIN_SECONDS_BETWEEN_CALLS',
  'AI_TOOL_SCHEMA_COMPAT',
  'AI_TURN_TIMEOUT_SECONDS',
  'AI_SERVICE_URL',
] as const;

export interface AiEnvCheckResult {
  lines: string[];
  warnings: string[];
}

export function checkAiEnvFile(envPath: string): AiEnvCheckResult {
  const parsed: Record<string, string> = fs.existsSync(envPath)
    ? dotenv.parse(fs.readFileSync(envPath, 'utf8'))
    : {};

  const isSet = (key: string): boolean => {
    const val = parsed[key];
    return typeof val === 'string' && val.trim().length > 0;
  };

  const lines: string[] = [];
  for (const key of GEMINI_ENV_VARS) {
    if (key === 'AI_API_KEY') {
      lines.push(`${key}: ${isSet(key) ? 'SET (hidden)' : 'MISSING'}`);
    } else {
      lines.push(`${key}: ${isSet(key) ? 'SET' : 'MISSING'}`);
    }
  }

  const warnings: string[] = [];
  if (isSet('AI_API_KEY') && parsed.AI_ALLOW_REMOTE_PROVIDER?.trim().toLowerCase() !== 'true') {
    warnings.push(
      'WARNING: AI_API_KEY is set while AI_ALLOW_REMOTE_PROVIDER is not true (the AI service will refuse to start against a remote endpoint).',
    );
  }
  if (!isSet('AI_SERVICE_URL')) {
    warnings.push(
      'WARNING: AI_SERVICE_URL is missing (the web assistant panel will show unavailable).',
    );
  }

  return { lines, warnings };
}

function main(): void {
  const envArgIdx = process.argv.indexOf('--env');
  const envPath =
    envArgIdx !== -1 && process.argv[envArgIdx + 1]
      ? path.resolve(process.argv[envArgIdx + 1]!)
      : path.join(REPO_ROOT, '.env');

  const result = checkAiEnvFile(envPath);
  for (const line of result.lines) {
    console.log(line);
  }
  for (const warn of result.warnings) {
    console.warn(warn);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main();
}

