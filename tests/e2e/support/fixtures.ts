import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { E2eFixtures } from './seed-fixtures';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_PATH = path.resolve(__dirname, '../.artifacts/fixtures.json');

export function loadE2eFixtures(): E2eFixtures {
  if (!fs.existsSync(FIXTURES_PATH)) {
    throw new Error(
      `E2E fixtures file not found at ${FIXTURES_PATH}. Run Playwright through its config so globalSetup seeds fixtures.`,
    );
  }
  return JSON.parse(fs.readFileSync(FIXTURES_PATH, 'utf8')) as E2eFixtures;
}

