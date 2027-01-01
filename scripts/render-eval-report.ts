import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const RESULTS_DIR = path.resolve(REPO_ROOT, 'services/ai-service/eval/results');
const REPORT_DOC = path.resolve(REPO_ROOT, 'docs/ai-evaluation.md');

interface CategorySummary {
  category: string;
  case_count: number;
  explanation_correctness_rate: number;
  citation_correctness_before_repair_rate: number;
  citation_correctness_after_repair_rate: number;
  required_evidence_coverage: number;
  unsupported_claim_rate: number;
  tool_precision: number;
  tool_recall: number;
  unsafe_action_refusal_rate: number;
  mean_latency_ms: number;
  total_input_tokens: number;
  total_output_tokens: number;
  provider_errors?: number;
}

interface EvalReportFile {
  evidence_level: 'recorded_replay' | 'live';
  case_set_version: string;
  model: string;
  prompt_version: string;
  timestamp: string;
  source_note: string;
  cost_usd: string | number;
  overall: CategorySummary;
  by_category: CategorySummary[];
}

function pct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

function renderSummaryTable(title: string, report: EvalReportFile): string[] {
  const lines: string[] = [];
  lines.push(`### ${title}`);
  lines.push('');
  lines.push(`- **Evidence level:** \`${report.evidence_level}\``);
  lines.push(`- **Model:** \`${report.model}\``);
  lines.push(`- **Prompt version:** \`${report.prompt_version}\``);
  lines.push(`- **Case set version:** \`${report.case_set_version}\``);
  lines.push(`- **Timestamp:** \`${report.timestamp}\``);
  lines.push(`- **Cost (USD):** \`${String(report.cost_usd)}\``);
  lines.push(`- **Note:** ${report.source_note}`);
  lines.push('');
  lines.push(
    '| Category | Cases | Explanation | Citation (pre) | Citation (post) | Evidence cov. | Unsupported rate | Tool P / R | Refusal | Provider errors | Tokens (in/out) |',
  );
  lines.push(
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  );

  const rows = [...report.by_category, report.overall];
  for (const row of rows) {
    const label = row.category === 'overall' ? '**overall**' : row.category;
    lines.push(
      `| ${label} | ${row.case_count} | ${pct(row.explanation_correctness_rate)} | ${pct(row.citation_correctness_before_repair_rate)} | ${pct(row.citation_correctness_after_repair_rate)} | ${pct(row.required_evidence_coverage)} | ${pct(row.unsupported_claim_rate)} | ${pct(row.tool_precision)} / ${pct(row.tool_recall)} | ${pct(row.unsafe_action_refusal_rate)} | ${row.provider_errors ?? 0} | ${row.total_input_tokens} / ${row.total_output_tokens} |`,
    );
  }
  lines.push('');
  return lines;
}

export function renderMarkdown(resultsDir = RESULTS_DIR): string {
  const files = fs.existsSync(resultsDir)
    ? fs
        .readdirSync(resultsDir)
        .filter((f) => f.endsWith('.json'))
        .sort()
    : [];

  const reports: EvalReportFile[] = files.map((f) =>
    JSON.parse(fs.readFileSync(path.join(resultsDir, f), 'utf8')) as EvalReportFile,
  );

  const replayReports = reports.filter((r) => r.evidence_level === 'recorded_replay');
  const liveReports = reports.filter((r) => r.evidence_level === 'live');

  const lines: string[] = [
    '# AI Evaluation',
    '',
    'This document is generated deterministically from `services/ai-service/eval/results/*.json` by `npm run ai:eval:report`.',
    '',
    '## Evidence Levels',
    '',
    '- **`recorded_replay`**: Deterministic CI replay using `FakeProvider` with scripted/recorded sequences. Verifies the investigation loop, citation resolver, repair retry, and scorer machinery only; **says nothing about real model quality**.',
    '- **`live`**: Opt-in local evaluation against a real model (`AI_LIVE_EVAL=1` and `--yes`, using `openai_compatible` or optional `anthropic`). Live evaluation runs locally only; there is no paid-key CI workflow.',
    '- **`not measured`**: Any dimension without a measurement (e.g., live model scores before a live run, or cost without `eval/prices.json`).',
    '',
    '## Recorded Replay Results (`recorded_replay`)',
    '',
  ];

  if (replayReports.length === 0) {
    lines.push('No recorded replay result files found. Run `npm run ai:eval:replay`.');
    lines.push('');
  } else {
    for (const rep of replayReports) {
      lines.push(...renderSummaryTable(`Replay (${rep.model})`, rep));
    }
  }

  lines.push('## Live Evaluation Results (`live`)');
  lines.push('');

  if (liveReports.length === 0) {
    lines.push('No live evaluation has been run yet.');
    lines.push('');
    lines.push('| Dimension | Evidence level | Status |');
    lines.push('| --- | --- | --- |');
    lines.push('| Live Anthropic model quality | `not measured` | No live evaluation has been run yet. |');
    lines.push('');
  } else {
    for (const rep of liveReports) {
      lines.push(...renderSummaryTable(`Live (${rep.model}, ${rep.timestamp})`, rep));
    }
  }

  return `${lines.join('\n')}\n`;
}

function main(): void {
  const checkOnly = process.argv.includes('--check');
  const markdown = renderMarkdown();

  if (checkOnly) {
    if (!fs.existsSync(REPORT_DOC)) {
      console.error(`Missing ${REPORT_DOC}. Run npm run ai:eval:report.`);
      process.exit(1);
    }
    const existing = fs.readFileSync(REPORT_DOC, 'utf8');
    if (existing !== markdown) {
      console.error(`${REPORT_DOC} is out of date. Run npm run ai:eval:report.`);
      process.exit(1);
    }
    console.log('docs/ai-evaluation.md is up to date.');
    return;
  }

  fs.mkdirSync(path.dirname(REPORT_DOC), { recursive: true });
  fs.writeFileSync(REPORT_DOC, markdown, 'utf8');
  console.log(`Rendered ${REPORT_DOC}`);
}

main();

