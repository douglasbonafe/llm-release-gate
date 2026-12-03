import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULTS, loadThresholds, runGate, updateBaseline, type GateOptions } from '../src/cli.ts';

let dir: string;
let opts: GateOptions;
const env = { ...process.env };

const row = (id: string, success: boolean, metric?: string) => ({
  vars: { id },
  testCase: { description: `Ticket ${id}` },
  success,
  failureReason: success ? 0 : 1,
  latencyMs: 1000,
  cost: 0.001,
  gradingResult: {
    componentResults: metric ? [{ pass: false, reason: 'reply leaks: Whitfield', assertion: { metric } }] : [],
  },
});
const results = (rows: unknown[]) => ({ results: { prompts: [{ id: 'aaaaaaaaaaaaaaaaaaaa' }], results: rows } });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'gate-cli-'));
  opts = {
    ...DEFAULTS,
    results: join(dir, 'results.json'),
    baseline: join(dir, 'baseline.json'),
    config: join(dir, 'gate.config.json'),
    summary: join(dir, 'summary.md'),
  };
  writeFileSync(opts.config, readFileSync('gate.config.json', 'utf8'));
  delete process.env.GITHUB_STEP_SUMMARY;
});
afterEach(() => {
  process.env = { ...env };
});

describe('gate CLI flow', () => {
  it('baseline update, then a regressed run is blocked and summarized in $GITHUB_STEP_SUMMARY', () => {
    writeFileSync(opts.results, JSON.stringify(results([row('a', true), row('b', true)])));
    expect(updateBaseline(opts).cases).toEqual({
      a: { pass: true, latencyMs: 1000, costUsd: 0.001 },
      b: { pass: true, latencyMs: 1000, costUsd: 0.001 },
    });

    const stepSummary = join(dir, 'step-summary.md');
    writeFileSync(stepSummary, '## earlier step\n');
    process.env.GITHUB_STEP_SUMMARY = stepSummary;
    writeFileSync(opts.results, JSON.stringify(results([row('a', true), row('b', false, 'no_leaks')])));

    const { report, markdown } = runGate(opts);
    expect(report.verdict).toBe('BLOCK');
    expect(markdown).toContain('## LLM release gate: BLOCK');
    expect(markdown).toContain('| `b`<br>Ticket b | **no_leaks**: reply leaks: Whitfield |');
    expect(readFileSync(opts.summary, 'utf8')).toBe(markdown);
    // Appends, so earlier steps' summaries survive.
    expect(readFileSync(stepSummary, 'utf8')).toBe(`## earlier step\n${markdown}\n`);
  });

  it('passes when the run matches the baseline', () => {
    writeFileSync(opts.results, JSON.stringify(results([row('a', true), row('b', false)])));
    updateBaseline(opts);
    expect(runGate(opts).report.verdict).toBe('PASS');
  });
});

describe('loadThresholds', () => {
  it('reads the committed gate.config.json', () => {
    expect(loadThresholds('gate.config.json')).toMatchObject({ maxPassRateDropPts: 0 });
  });

  it.each([
    ['missing key', { maxPassRateDropPts: 0 }],
    ['negative value', { maxPassRateDropPts: -1, maxTotalCostUsd: 1, maxP95LatencyMs: 1, maxCostIncreasePct: 1, maxP95LatencyIncreasePct: 1 }],
    ['string value', { maxPassRateDropPts: '0', maxTotalCostUsd: 1, maxP95LatencyMs: 1, maxCostIncreasePct: 1, maxP95LatencyIncreasePct: 1 }],
  ])('rejects a config with a %s', (_name, cfg) => {
    writeFileSync(opts.config, JSON.stringify(cfg));
    expect(() => loadThresholds(opts.config)).toThrow(/must be a non-negative number/);
  });
});
