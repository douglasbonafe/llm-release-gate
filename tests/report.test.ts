import { describe, expect, it } from 'vitest';
import { evaluateGate, toBaseline, type Thresholds } from '../src/gate.ts';
import { renderMarkdown } from '../src/report.ts';
import type { CaseResult } from '../src/results.ts';

const T: Thresholds = { maxPassRateDropPts: 0, maxTotalCostUsd: 1, maxP95LatencyMs: 5000, maxCostIncreasePct: 50, maxP95LatencyIncreasePct: 50 };
const row = (id: string, pass: boolean, over: Partial<CaseResult> = {}): CaseResult => ({
  id, description: `Ticket ${id}`, pass, failures: [], latencyMs: 100, costUsd: 0.001, ...over,
});
const baseline = toBaseline('p1', [row('a', true), row('b', true), row('c', false)]);

describe('renderMarkdown', () => {
  it('lists every check, new failures with their assertions, and errors', () => {
    const md = renderMarkdown(
      evaluateGate(
        baseline,
        [
          row('a', false, { failures: [{ metric: 'refund_policy', reason: 'refund $59 exceeds | policy\namount $0' }] }),
          row('b', false, { error: 'MISSING_RECORDING: no cassette' }),
          row('c', false),
        ],
        T,
        'p2',
      ),
    );
    expect(md).toContain('## LLM release gate: BLOCK');
    expect(md).toContain('Prompt template changed: `p1` (baseline) -> `p2`.');
    expect(md).toContain('| No new failing case | **FAIL** | a |');
    expect(md).toContain('| Pass rate vs baseline | **FAIL** | 0.0% vs 66.7% (max drop 0 pts) |');
    // Pipes are escaped and newlines flattened so the table stays intact.
    expect(md).toContain('| `a`<br>Ticket a | **refund_policy**: refund $59 exceeds \\| policy amount $0 |');
    expect(md).toContain('### Provider errors');
    expect(md).toContain('| `b`<br>Ticket b | MISSING_RECORDING: no cassette |');
    expect(md).toContain('- Known failures, also failing in baseline: c');
  });

  it('suggests a baseline update when a passing run fixed a case', () => {
    const md = renderMarkdown(evaluateGate(baseline, [row('a', true), row('b', true), row('c', true)], T, 'p1'));
    expect(md).toContain('## LLM release gate: PASS');
    expect(md).toContain('Prompt template unchanged since the baseline (`p1`).');
    expect(md).toContain('- Fixed (failed in baseline, pass now): c');
    expect(md).toContain('npm run baseline:update');
  });
});
