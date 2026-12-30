import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const ALLOWLIST = new Set([
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'MPL-2.0',
  '0BSD',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'Unlicense',
  'Python-2.0',
  'PSF-2.0',
]);

// Known Python classifier/string normalizations to standard SPDX identifiers.
const NORMALIZE_MAP: Record<string, string> = {
  'MIT License': 'MIT',
  'Apache Software License': 'Apache-2.0',
  'Apache 2.0': 'Apache-2.0',
  'BSD License': 'BSD-3-Clause',
  'BSD-3-Clause': 'BSD-3-Clause',
  'BSD-2-Clause': 'BSD-2-Clause',
  'ISC License (ISCL)': 'ISC',
  'Mozilla Public License 2.0 (MPL 2.0)': 'MPL-2.0',
  'Python Software Foundation License': 'PSF-2.0',
  PSFL: 'PSF-2.0',
};

function normalizeLicense(raw: string | undefined | null): string {
  if (!raw) return 'UNKNOWN';
  const trimmed = raw.trim().replace(/^\((.*)\)$/, '$1').trim();
  if (!trimmed || trimmed.toUpperCase() === 'UNKNOWN') return 'UNKNOWN';
  if (trimmed.includes('Apache License, Version 2.0') || trimmed.startsWith('Apache License')) {
    return 'Apache-2.0';
  }
  return NORMALIZE_MAP[trimmed] ?? trimmed;
}

// Documented license exceptions (explained in docs/free-stack.md).
const DOCUMENTED_EXCEPTIONS: Record<string, string> = {
  '@fontsource-variable/inter': 'OFL-1.1 (SIL Open Font License 1.1)',
  '@fontsource-variable/jetbrains-mono': 'OFL-1.1 (SIL Open Font License 1.1)',
  busboy: 'MIT upstream (missing SPDX license field in npm metadata)',
  streamsearch: 'MIT upstream (missing SPDX license field in npm metadata)',
};

function isAllowedLicense(expr: string, pkgName: string): boolean {
  if (pkgName in DOCUMENTED_EXCEPTIONS) return true;
  if (expr === 'UNKNOWN') return false;
  if (ALLOWLIST.has(expr)) return true;
  if (/\s+OR\s+/i.test(expr)) {
    const parts = expr.split(/\s+OR\s+/i).map((p) => normalizeLicense(p));
    return parts.some((p) => ALLOWLIST.has(p));
  }
  if (/\s+AND\s+/i.test(expr)) {
    const parts = expr.split(/\s+AND\s+/i).map((p) => normalizeLicense(p));
    return parts.every((p) => ALLOWLIST.has(p));
  }
  return false;
}

interface PkgLicense {
  ecosystem: 'npm' | 'python';
  name: string;
  version: string;
  license: string;
}

function collectNpmProdLicenses(): PkgLicense[] {
  const lockPath = path.join(REPO_ROOT, 'package-lock.json');
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as {
    packages?: Record<string, { version?: string; license?: string; dev?: boolean }>;
  };
  const out: PkgLicense[] = [];
  const seen = new Set<string>();

  for (const [pkgPath, meta] of Object.entries(lock.packages ?? {})) {
    if (!pkgPath.startsWith('node_modules/') || meta.dev === true) continue;
    const parts = pkgPath.split('node_modules/');
    const name = parts[parts.length - 1]!;
    if (name.startsWith('@reconly/')) continue;
    const version = meta.version ?? '0.0.0';
    const key = `${name}@${version}`;
    if (seen.has(key)) continue;
    seen.add(key);

    let license = normalizeLicense(meta.license);
    if (license === 'UNKNOWN') {
      const pjPath = path.join(REPO_ROOT, pkgPath, 'package.json');
      if (fs.existsSync(pjPath)) {
        const pj = JSON.parse(fs.readFileSync(pjPath, 'utf8')) as { license?: string };
        license = normalizeLicense(pj.license);
      }
    }
    out.push({ ecosystem: 'npm', name, version, license });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function collectPythonLicenses(): PkgLicense[] {
  const pyBin = path.join(REPO_ROOT, 'services/ai-service/.venv/bin/python');
  if (!fs.existsSync(pyBin)) {
    return [];
  }
  const script = `
import importlib.metadata as md, json
rows = []
for dist in md.distributions():
    meta = dist.metadata
    lic = meta.get("License-Expression") or meta.get("License") or ""
    if not lic or lic.strip().upper() == "UNKNOWN":
        for c in meta.get_all("Classifier") or []:
            if c.startswith("License :: OSI Approved :: "):
                lic = c.split("License :: OSI Approved :: ", 1)[1]
                break
    rows.append({"name": meta["Name"], "version": dist.version, "license": lic})
print(json.dumps(rows))
`;
  const raw = execFileSync(pyBin, ['-c', script], { encoding: 'utf8' });
  const parsed = JSON.parse(raw) as Array<{ name: string; version: string; license: string }>;
  return parsed
    .filter((p) => p.name !== 'reconly-ai')
    .map((p) => ({
      ecosystem: 'python' as const,
      name: p.name,
      version: p.version,
      license: normalizeLicense(p.license),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function main(): void {
  const npmPkgs = collectNpmProdLicenses();
  const pyPkgs = collectPythonLicenses();
  const all = [...npmPkgs, ...pyPkgs];

  const byLicense = new Map<string, number>();
  const unknown: PkgLicense[] = [];
  const disallowed: PkgLicense[] = [];

  for (const p of all) {
    byLicense.set(p.license, (byLicense.get(p.license) ?? 0) + 1);
    if (p.name in DOCUMENTED_EXCEPTIONS) {
      continue;
    }
    if (p.license === 'UNKNOWN') {
      unknown.push(p);
    } else if (!isAllowedLicense(p.license, p.name)) {
      disallowed.push(p);
    }
  }

  console.log(`Scanned ${npmPkgs.length} npm production packages and ${pyPkgs.length} Python packages.`);
  console.log('License counts:');
  for (const [lic, count] of Array.from(byLicense.entries()).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${lic}: ${count}`);
  }

  if (unknown.length > 0) {
    console.error('\nPackages with UNKNOWN license (manual review required):');
    for (const p of unknown) {
      console.error(`  [${p.ecosystem}] ${p.name}@${p.version}`);
    }
  }

  if (disallowed.length > 0) {
    console.error('\nPackages outside license allowlist:');
    for (const p of disallowed) {
      console.error(`  [${p.ecosystem}] ${p.name}@${p.version} (${p.license})`);
    }
  }

  if (unknown.length > 0 || disallowed.length > 0) {
    process.exit(1);
  }
  console.log('\nAll inspected dependencies match the free-software license allowlist.');
}

main();
