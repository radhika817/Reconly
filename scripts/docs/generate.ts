import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateApiDoc } from './gen-api-doc.js';
import { generateConfigTable } from './gen-config-table.js';
import { generateRepoTree } from './gen-tree.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

function replaceMarkerSection(
  content: string,
  marker: string,
  replacement: string,
): string {
  const startTag = `<!-- GENERATED:${marker} -->`;
  const endTag = `<!-- /GENERATED:${marker} -->`;
  const startIdx = content.indexOf(startTag);
  const endIdx = content.indexOf(endTag);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    throw new Error(`Missing or malformed marker ${startTag} ... ${endTag}`);
  }
  const before = content.slice(0, startIdx + startTag.length);
  const after = content.slice(endIdx);
  return `${before}\n${replacement}\n${after}`;
}

function main(): void {
  const checkOnly = process.argv.includes('--check');
  const readmePath = path.join(REPO_ROOT, 'README.md');
  const apiDocPath = path.join(REPO_ROOT, 'docs/api.md');

  const expectedApiDoc = generateApiDoc();
  if (!checkOnly) {
    fs.writeFileSync(apiDocPath, expectedApiDoc, 'utf8');
  }
  const treeBlock = generateRepoTree(REPO_ROOT);
  const configBlock = generateConfigTable(REPO_ROOT);

  if (!fs.existsSync(readmePath)) {
    throw new Error('Missing README.md at repository root');
  }
  const currentReadme = fs.readFileSync(readmePath, 'utf8');
  let updatedReadme = replaceMarkerSection(currentReadme, 'TREE', treeBlock);
  updatedReadme = replaceMarkerSection(updatedReadme, 'CONFIG', configBlock);

  if (checkOnly) {
    const diffs: string[] = [];
    if (!fs.existsSync(apiDocPath) || fs.readFileSync(apiDocPath, 'utf8') !== expectedApiDoc) {
      diffs.push('docs/api.md');
    }
    if (currentReadme !== updatedReadme) {
      diffs.push('README.md');
    }
    if (diffs.length > 0) {
      console.error(`Generated docs out of date: ${diffs.join(', ')}. Run npm run docs:generate.`);
      process.exit(1);
    }
    console.log('Generated docs are up to date (README.md, docs/api.md).');
    return;
  }

  fs.writeFileSync(apiDocPath, expectedApiDoc, 'utf8');
  fs.writeFileSync(readmePath, updatedReadme, 'utf8');
  console.log('Generated README.md sections and docs/api.md.');
}

main();
