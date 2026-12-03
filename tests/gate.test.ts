import { describe, expect, it } from 'vitest';
import { evaluateGate, p95, toBaseline, type Baseline, type Thresholds } from '../src/gate.ts';
import type { CaseResult } from '../src/results.ts';

const T: Thresholds = {
  maxPassRateDropPts: 0,
  maxTotalCostUsd: 0.01,
  maxP95LatencyMs: 2500,
  maxCostIncreasePct: 20,
  maxP95LatencyIncreasePct: 25,
};

const row = (id: string, pass: boolean, over: Partial<CaseResult> = {}): CaseResult => ({
  id,
  description: `case ${id}`,
  pass,
  failures: pass ? [] : [{ metric: 'refund_policy', reason: 'refund $59 exceeds policy amount $0' }],
  latencyMs: 1000,
  costUsd: 0.001,
  ...over,
});

// Baseline: a, b, c pass; d is a known failure. Total cost $0.004, p95 latency 1000 ms.
const baseline: Baseline = toBaseline('abc', [row('a', true), row('b', true), row('c', true), row('d', false)]);
const failed = (r: ReturnType<typeof evaluateGate>) => r.checks.filter((c) => !c.ok).map((c) => c.name);

describe('p95 (nearest rank)', () => {
  it('matches hand-computed values', () => {
    expect(p95([])).toBe(0);
    expect(p95([700])).toBe(700);
    expect(p95(Array.from({ length: 20 }, (_, i) => i + 1))).toBe(19); // rank ceil(19) = 19
    expect(p95(Array.from({ length: 100 }, (_, i) => 100 - i))).toBe(95); // unsorted input
    expect(p95([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])).toBe(12); // ceil(11.4) = 12
  });
});

describe('evaluateGate', () => {
  it('passes an unchanged run, keeping the known failure as informational', () => {
    const r = evaluateGate(baseline, [row('a', true), row('b', true), row('c', true), row('d', false)], T, 'abc');
    expect(r.verdict).toBe('PASS');
    expect(r.stillFailing).toEqual(['d']);
    expect(r.newFailures).toEqual([]);
  });

  it('blocks a case that passed in the baseline and fails now, with the failing assertion', () => {
    const r = evaluateGate(baseline, [row('a', true), row('b', false), row('c', true), row('d', false)], T);
    expect(r.verdict).toBe('BLOCK');
    expect(r.newFailures.map((c) => c.id)).toEqual(['b']);
    expect(r.newFailures[0].failures[0].metric).toBe('refund_policy');
    expect(failed(r)).toEqual(['No new failing case', 'Pass rate vs baseline']);
  });

  it('a swap (one fixed, one broken) keeps the pass rate but still blocks on the new failure', () => {
    const r = evaluateGate(baseline, [row('a', false), row('b', true), row('c', true), row('d', true)], T);
    expect(r.stats.candidate.passRate).toBe(r.stats.baseline.passRate);
    expect(failed(r)).toEqual(['No new failing case']);
    expect(r.fixedCases).toEqual(['d']);
  });

  it('blocks a pass-rate drop caused only by new cases that fail', () => {
    const cand = [row('a', true), row('b', true), row('c', true), row('d', false), row('e', false), row('f', false)];
    const r = evaluateGate(baseline, cand, { ...T, maxTotalCostUsd: 1, maxCostIncreasePct: 100 });
    expect(r.addedCases).toEqual(['e', 'f']);
    expect(r.newFailures).toEqual([]);
    expect(failed(r)).toEqual(['Pass rate vs baseline']); // 50% vs 75%
  });

  it('allows a drop within maxPassRateDropPts and blocks one beyond it', () => {
    const cand = [row('a', true), row('b', true), row('c', true), row('d', false), row('e', false)]; // 60% vs 75%
    const loose = { ...T, maxTotalCostUsd: 1, maxCostIncreasePct: 100 };
    expect(evaluateGate(baseline, cand, { ...loose, maxPassRateDropPts: 15 }).verdict).toBe('PASS');
    expect(evaluateGate(baseline, cand, { ...loose, maxPassRateDropPts: 14.9 }).verdict).toBe('BLOCK');
  });

  it('blocks when a baseline case disappears from the suite', () => {
    const r = evaluateGate(baseline, [row('a', true), row('b', true), row('c', true)], T);
    expect(r.missingCases).toEqual(['d']);
    expect(failed(r)).toContain('No baseline case removed');
  });

  it('blocks provider errors (missing recordings) and keeps them out of the new-failure list', () => {
    const r = evaluateGate(
      baseline,
      [row('a', false, { error: 'MISSING_RECORDING: no cassette', failures: [] }), row('b', true), row('c', true), row('d', false)],
      T,
    );
    expect(r.errors.map((e) => e.id)).toEqual(['a']);
    expect(r.newFailures).toEqual([]);
    expect(failed(r)).toContain('No provider errors / missing recordings');
  });

  it('blocks an empty candidate run', () => {
    const r = evaluateGate(baseline, [], T);
    expect(r.verdict).toBe('BLOCK');
    expect(failed(r)).toContain('Candidate produced results');
  });

  it('cost budget: relative limit is inclusive at +20% and blocks above it', () => {
    const at = [row('a', true, { costUsd: 0.0012 }), row('b', true, { costUsd: 0.0012 }), row('c', true, { costUsd: 0.0012 }), row('d', false, { costUsd: 0.0012 })];
    expect(evaluateGate(baseline, at, T).verdict).toBe('PASS'); // $0.0048 = +20%
    const over = at.map((r) => ({ ...r, costUsd: 0.00121 }));
    expect(failed(evaluateGate(baseline, over, T))).toEqual(['Total cost budget']); // +21%
  });

  it('cost budget: absolute cap applies even when the baseline was just as expensive', () => {
    const r = evaluateGate(baseline, [row('a', true), row('b', true), row('c', true), row('d', false)], {
      ...T,
      maxTotalCostUsd: 0.0035,
    });
    expect(failed(r)).toEqual(['Total cost budget']);
  });

  it('latency budget: blocks on the relative increase and on the absolute cap', () => {
    const slow = (ms: number) => [row('a', true), row('b', true), row('c', true, { latencyMs: ms }), row('d', false)];
    expect(evaluateGate(baseline, slow(1250), T).verdict).toBe('PASS'); // +25% exactly
    expect(failed(evaluateGate(baseline, slow(1260), T))).toEqual(['p95 latency budget']);
    expect(failed(evaluateGate(baseline, slow(1250), { ...T, maxP95LatencyMs: 1200 }))).toEqual(['p95 latency budget']);
  });

  it('errored cases do not count toward cost or latency', () => {
    const r = evaluateGate(baseline, [row('a', false, { error: 'boom', latencyMs: 99999, costUsd: 5 }), row('b', true)], T);
    expect(r.stats.candidate.p95LatencyMs).toBe(1000);
    expect(r.stats.candidate.totalCostUsd).toBeCloseTo(0.001, 9);
  });
});

describe('toBaseline', () => {
  it('records pass/latency/cost per case, sorted by id', () => {
    const b = toBaseline('p1', [row('z', true, { latencyMs: 5, costUsd: 0.5 }), row('m', false)]);
    expect(Object.keys(b.cases)).toEqual(['m', 'z']);
    expect(b.cases.z).toEqual({ pass: true, latencyMs: 5, costUsd: 0.5 });
  });

  it('refuses an empty run or a run with provider errors', () => {
    expect(() => toBaseline('p', [])).toThrow(/empty/);
    expect(() => toBaseline('p', [row('a', false, { error: 'MISSING_RECORDING' })])).toThrow(/provider errors/);
  });
});
