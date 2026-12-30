import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const ALLOWLIST_PATH = path.join(__dirname, 'secrets-allowlist.json');

interface AllowlistConfig {
  ignoredDirs: string[];
  ignoredFiles: string[];
  ignoredExtensions: string[];
  allowedExactMatches: string[];
  allowedRegexes: string[];
}

interface Finding {
  file: string;
  line: number;
  rule: string;
  snippet: string;
}

function shannonEntropy(str: string): number {
  const counts = new Map<string, number>();
  for (const ch of str) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  for (const c of counts.values()) {
    const p = c / str.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function walkFiles(dir: string, cfg: AllowlistConfig, out: string[]): void {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(REPO_ROOT, full).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      if (cfg.ignoredDirs.includes(entry.name) || cfg.ignoredDirs.includes(rel)) {
        continue;
      }
      walkFiles(full, cfg, out);
    } else if (entry.isFile()) {
      if (cfg.ignoredFiles.includes(entry.name) || cfg.ignoredFiles.includes(rel)) {
        continue;
      }
      const ext = path.extname(entry.name).toLowerCase();
      if (cfg.ignoredExtensions.includes(ext)) {
        continue;
      }
      out.push(full);
    }
  }
}

function isAllowlisted(match: string, cfg: AllowlistConfig, compiled: RegExp[]): boolean {
  if (cfg.allowedExactMatches.some((a) => match.includes(a))) {
    return true;
  }
  return compiled.some((re) => re.test(match));
}

function main(): void {
  const cfg = JSON.parse(fs.readFileSync(ALLOWLIST_PATH, 'utf8')) as AllowlistConfig;
  const compiledAllow = cfg.allowedRegexes.map((r) => new RegExp(r));

  const files: string[] = [];
  walkFiles(REPO_ROOT, cfg, files);

  const rules: Array<{ name: string; regex: RegExp; checkEntropy?: boolean }> = [
    { name: 'private_key_header', regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g },
    { name: 'aws_access_key', regex: /\bAKIA[0-9A-Z]{16}\b/g },
    { name: 'anthropic_api_key', regex: /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g },
    {
      name: 'high_entropy_secret_assignment',
      regex: /(?:secret|api_key|apikey|auth_token|access_token|private_key)\s*[:=]\s*['"]([A-Za-z0-9+/=_-]{24,})['"]/gi,
      checkEntropy: true,
    },
  ];

  const findings: Finding[] = [];
  for (const file of files) {
    const stat = fs.statSync(file);
    if (stat.size > 1_048_576) continue;
    const content = fs.readFileSync(file, 'utf8');
    if (content.includes('\u0000')) continue;

    const rel = path.relative(REPO_ROOT, file).replace(/\\/g, '/');
    const lines = content.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const lineText = lines[i]!;
      for (const rule of rules) {
        rule.regex.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = rule.regex.exec(lineText)) !== null) {
          const candidate = m[1] ?? m[0];
          if (rule.checkEntropy && shannonEntropy(candidate) < 3.8) {
            continue;
          }
          if (isAllowlisted(candidate, cfg, compiledAllow)) {
            continue;
          }
          findings.push({
            file: rel,
            line: i + 1,
            rule: rule.name,
            snippet: candidate.slice(0, 12) + '...',
          });
        }
      }
    }
  }

  if (findings.length > 0) {
    console.error(`Secrets scan found ${findings.length} potential secret(s):`);
    for (const f of findings) {
      console.error(`  ${f.file}:${f.line} [${f.rule}] ${f.snippet}`);
    }
    process.exit(1);
  }

  console.log(`Secrets scan passed (${files.length} files scanned, 0 findings).`);
}

main();

