import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../../..');

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('deploy:gen-env & docker-compose.prod.yml', () => {
  it('generates unique 0600 secrets, refuses overwrite without force, rejects invalid origins, and never prints secrets', async () => {
    const { generateProdEnv } = (await import(
      pathToFileURL(path.join(REPO_ROOT, 'scripts/deploy/gen-env.ts')).href
    )) as {
      generateProdEnv: (opts?: {
        outPath?: string;
        examplePath?: string;
        origin?: string;
        force?: boolean;
      }) => {
        outPath: string;
        origin: string;
        publicHost: string;
        httpOnly: boolean;
        variableNames: string[];
      };
    };
    const dir = mkdtempSync(path.join(tmpdir(), 'reconly-genenv-'));
    tempDirs.push(dir);
    const out1 = path.join(dir, 'env1');
    const out2 = path.join(dir, 'env2');

    const res1 = generateProdEnv({ outPath: out1, origin: 'https://reconly.local:8443' });
    generateProdEnv({ outPath: out2, origin: 'https://reconly.local:8443' });

    expect(res1.publicHost).toBe('reconly.local');
    expect(res1.httpOnly).toBe(false);
    expect(statSync(out1).mode & 0o777).toBe(0o600);

    const raw1 = readFileSync(out1, 'utf8');
    const raw2 = readFileSync(out2, 'utf8');
    expect(raw1).not.toBe(raw2);
    expect(raw1).toContain('WEB_ORIGIN=https://reconly.local:8443');
    expect(raw1).toContain('HTTPS_PORT=8443');
    expect(raw1).not.toContain('CHANGE_ME_');

    expect(() => generateProdEnv({ outPath: out1 })).toThrow(/Refusing to overwrite/);
    expect(() => generateProdEnv({ outPath: out1, force: true })).not.toThrow();

    for (const bad of ['not-a-url', 'ftp://localhost', 'https://localhost/sub', 'https://user:pass@localhost']) {
      expect(() => generateProdEnv({ outPath: path.join(dir, 'bad'), origin: bad })).toThrow();
    }

    const cliOut = path.join(dir, 'cli.env');
    const stdout = execFileSync(
      process.execPath,
      ['./node_modules/.bin/tsx', 'scripts/deploy/gen-env.ts', '--out', cliOut],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    const cliFile = readFileSync(cliOut, 'utf8');
    const secretLine = cliFile.split('\n').find((l) => l.startsWith('AI_TOKEN_SECRET='))!;
    const secretVal = secretLine.slice('AI_TOKEN_SECRET='.length);
    expect(secretVal.length).toBeGreaterThanOrEqual(48);
    expect(stdout).not.toContain(secretVal);
    expect(stdout).toContain('AI_TOKEN_SECRET');
  });

  it('validates docker-compose.prod.yml security, port, secret, and healthcheck invariants', () => {
    const jsonOut = execFileSync(
      'docker',
      [
        'compose',
        '-f',
        'docker-compose.prod.yml',
        '--env-file',
        '.env.prod.example',
        '--profile',
        'ai',
        'config',
        '--format',
        'json',
      ],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        env: { ...process.env, AI_MODEL: 'llama3.2' },
      },
    );
    const cfg = JSON.parse(jsonOut) as {
      services: Record<
        string,
        {
          ports?: unknown[];
          privileged?: boolean;
          network_mode?: string;
          volumes?: Array<{ source?: string }>;
          environment?: Record<string, string>;
          healthcheck?: unknown;
          restart?: string;
        }
      >;
    };

    const services = cfg.services;
    expect(Object.keys(services).sort()).toEqual([
      'ai-service',
      'api',
      'migrate',
      'postgres',
      'web',
      'worker',
    ]);

    for (const [name, svc] of Object.entries(services)) {
      if (name === 'web') {
        expect(svc.ports?.length).toBeGreaterThan(0);
      } else {
        expect(svc.ports ?? []).toEqual([]);
      }
      expect(svc.privileged).not.toBe(true);
      expect(svc.network_mode).not.toBe('host');
      const volSources = (svc.volumes ?? []).map((v) => v.source ?? '');
      expect(volSources.some((s) => s.includes('docker.sock'))).toBe(false);

      if (name !== 'migrate') {
        expect(svc.healthcheck).toBeDefined();
        expect(svc.restart).toBe('unless-stopped');
      }
    }

    for (const [name, svc] of Object.entries(services)) {
      const envKeys = Object.keys(svc.environment ?? {});
      if (name !== 'migrate') {
        expect(envKeys).not.toContain('MIGRATION_DATABASE_URL');
      }
      if (name !== 'migrate' && name !== 'postgres') {
        expect(envKeys).not.toContain('POSTGRES_PASSWORD');
      }
    }

    const aiEnvKeys = Object.keys(services['ai-service']!.environment ?? {});
    expect(aiEnvKeys).not.toContain('DATABASE_URL');
    expect(aiEnvKeys).not.toContain('MIGRATION_DATABASE_URL');
    expect(aiEnvKeys).not.toContain('AI_TOKEN_SECRET');
  });
});

