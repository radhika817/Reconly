import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../../..');

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

describe('scripts/ai-env-check.ts', () => {
  it('prints only SET/MISSING names, hides AI_API_KEY completely, and emits expected warnings', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'reconly-ai-env-'));
    tempDirs.push(dir);
    const fakeKey = 'AIzaSyFakeKeyThatMustNeverAppearInLogs123456';
    const envFile = path.join(dir, 'test.env');
    writeFileSync(
      envFile,
      [
        'AI_PROVIDER=openai_compatible',
        'AI_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai/',
        'AI_MODEL=gemini-model-placeholder',
        `AI_API_KEY=${fakeKey}`,
        'AI_ALLOW_REMOTE_PROVIDER=false',
      ].join('\n'),
      'utf8',
    );

    const res = spawnSync(
      process.execPath,
      ['./node_modules/.bin/tsx', 'scripts/ai-env-check.ts', '--env', envFile],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );

    expect(res.status).toBe(0);
    expect(res.stdout).not.toContain(fakeKey);
    expect(res.stderr).not.toContain(fakeKey);
    expect(res.stdout).not.toContain('gemini-model-placeholder');
    expect(res.stdout).not.toContain('generativelanguage.googleapis.com');
    expect(res.stdout).toContain('AI_PROVIDER: SET');
    expect(res.stdout).toContain('AI_API_KEY: SET (hidden)');
    expect(res.stdout).toContain('AI_SERVICE_URL: MISSING');
    expect(res.stderr).toContain('WARNING: AI_API_KEY is set while AI_ALLOW_REMOTE_PROVIDER is not true');
    expect(res.stderr).toContain('WARNING: AI_SERVICE_URL is missing');
  });
});
