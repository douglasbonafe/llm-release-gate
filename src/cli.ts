// Gate CLI.
//   tsx src/cli.ts                    compare out/results.json with baseline/baseline.json; exit 1 on BLOCK
//   tsx src/cli.ts --update-baseline  write baseline/baseline.json from out/results.json
// Options: --results <file> --baseline <file> --config <file> --summary <file> --title <text>
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { evaluateGate, toBaseline, type Baseline, type GateReport, type Thresholds } from './gate.ts';
import { renderMarkdown } from './report.ts';
import { parsePromptfooResults } from './results.ts';

export type GateOptions = {
  results: string;
  baseline: string;
  config: string;
  summary: string;
  title: string;
};

export const DEFAULTS: GateOptions = {
  results: 'out/results.json',
  baseline: 'baseline/baseline.json',
  config: 'gate.config.json',
  summary: 'out/gate-summary.md',
  title: 'LLM release gate',
};

const readJson = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'));

const THRESHOLD_KEYS: (keyof Thresholds)[] = [
  'maxPassRateDropPts',
  'maxTotalCostUsd',
  'maxP95LatencyMs',
  'maxCostIncreasePct',
  'maxP95LatencyIncreasePct',
];

export function loadThresholds(file: string): Thresholds {
  const raw = readJson(file) as Record<string, unknown>;
  for (const key of THRESHOLD_KEYS) {
    if (typeof raw[key] !== 'number' || !Number.isFinite(raw[key]) || (raw[key] as number) < 0) {
      throw new Error(`${file}: "${key}" must be a non-negative number`);
    }
  }
  return raw as Thresholds;
}

/** Runs the gate, writes the Markdown summary (and $GITHUB_STEP_SUMMARY when set). */
export function runGate(opts: GateOptions): { report: GateReport; markdown: string } {
  const run = parsePromptfooResults(readJson(opts.results));
  const baseline = readJson(opts.baseline) as Baseline;
  const report = evaluateGate(baseline, run.cases, loadThresholds(opts.config), run.promptId);
  const markdown = renderMarkdown(report, opts.title);
  mkdirSync(dirname(opts.summary), { recursive: true });
  writeFileSync(opts.summary, markdown);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
  return { report, markdown };
}

export function updateBaseline(opts: GateOptions): Baseline {
  const run = parsePromptfooResults(readJson(opts.results));
  const baseline = toBaseline(run.promptId, run.cases);
  mkdirSync(dirname(opts.baseline), { recursive: true });
  writeFileSync(opts.baseline, `${JSON.stringify(baseline, null, 2)}\n`);
  return baseline;
}

function main(): number {
  const { values } = parseArgs({
    options: {
      results: { type: 'string', default: DEFAULTS.results },
      baseline: { type: 'string', default: DEFAULTS.baseline },
      config: { type: 'string', default: DEFAULTS.config },
      summary: { type: 'string', default: DEFAULTS.summary },
      title: { type: 'string', default: DEFAULTS.title },
      'update-baseline': { type: 'boolean', default: false },
    },
  });
  const opts = values as GateOptions & { 'update-baseline': boolean };
  try {
    if (opts['update-baseline']) {
      const b = updateBaseline(opts);
      const passed = Object.values(b.cases).filter((c) => c.pass).length;
      console.log(`Wrote ${opts.baseline}: ${passed}/${Object.keys(b.cases).length} cases passing.`);
      return 0;
    }
    const { report, markdown } = runGate(opts);
    console.log(markdown);
    return report.verdict === 'PASS' ? 0 : 1;
  } catch (err) {
    console.error(`gate: ${(err as Error).message}`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exit(main());
