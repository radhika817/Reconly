import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function collectMarkdownFiles(): string[] {
  const files: string[] = [];
  for (const rootFile of ['README.md', 'CHANGELOG.md']) {
    const full = path.join(REPO_ROOT, rootFile);
    if (fs.existsSync(full)) files.push(full);
  }
  function walk(dir: string): void {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        files.push(full);
      }
    }
  }
  walk(path.join(REPO_ROOT, 'docs'));
  return files.sort();
}

function headingSlug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[`*_~()[\]{}:.,/?!'"\\&]/g, '')
    .trim()
    .replace(/ /g, '-');
}

function extractAnchors(mdContent: string): Set<string> {
  const anchors = new Set<string>();
  let inFence = false;
  for (const line of mdContent.split('\n')) {
    if (/^```/.test(line.trim())) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = line.match(/^#{1,6}\s+(.+)$/);
    if (m) {
      anchors.add(headingSlug(m[1]!));
    }
  }
  return anchors;
}

function main(): void {
  const files = collectMarkdownFiles();
  const anchorCache = new Map<string, Set<string>>();
  for (const f of files) {
    anchorCache.set(f, extractAnchors(fs.readFileSync(f, 'utf8')));
  }

  const errors: string[] = [];
  const linkRe = /!?\[[^\]]*\]\(([^)]+)\)/g;

  for (const file of files) {
    const relFile = path.relative(REPO_ROOT, file);
    const content = fs.readFileSync(file, 'utf8');
    const lines = content.split('\n');

    let inFence = false;
    let fenceLang = '';
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx]!;
      const fenceMatch = line.trim().match(/^```(.*)$/);
      if (fenceMatch) {
        if (!inFence) {
          inFence = true;
          fenceLang = fenceMatch[1]!.trim();
          if (fenceLang === 'mermaid' && idx + 1 < lines.length && lines[idx + 1]!.trim() === '```') {
            errors.push(`${relFile}:${idx + 1} empty mermaid block`);
          }
        } else {
          inFence = false;
          fenceLang = '';
        }
        continue;
      }
      if (inFence) continue;

      linkRe.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = linkRe.exec(line)) !== null) {
        const rawTarget = m[1]!.trim().split(/\s+/)[0]!;
        if (
          rawTarget.startsWith('http://') ||
          rawTarget.startsWith('https://') ||
          rawTarget.startsWith('mailto:')
        ) {
          continue;
        }
        const [pathPart, anchorPart] = rawTarget.split('#');
        const targetFile = pathPart
          ? path.resolve(path.dirname(file), decodeURIComponent(pathPart))
          : file;

        if (!fs.existsSync(targetFile)) {
          errors.push(`${relFile}:${idx + 1} broken link -> ${rawTarget}`);
          continue;
        }
        if (anchorPart && targetFile.endsWith('.md')) {
          const anchors = anchorCache.get(targetFile) ?? extractAnchors(fs.readFileSync(targetFile, 'utf8'));
          if (!anchors.has(anchorPart.toLowerCase())) {
            errors.push(`${relFile}:${idx + 1} missing anchor #${anchorPart} in ${path.relative(REPO_ROOT, targetFile)}`);
          }
        }
      }
    }

    if (inFence) {
      errors.push(`${relFile}: unclosed code fence (lang=${fenceLang || 'none'})`);
    }
  }

  if (errors.length > 0) {
    console.error(`Found ${errors.length} doc link/mermaid error(s):`);
    for (const e of errors) console.error(`  ${e}`);
    process.exit(1);
  }
  console.log(`Checked ${files.length} markdown files: 0 broken links or unclosed fences.`);
}

main();
