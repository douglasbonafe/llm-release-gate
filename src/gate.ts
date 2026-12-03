// Release-gate policy: compares a candidate run against the committed baseline.
// Pure functions only; the CLI (src/cli.ts) does the I/O.
import type { CaseResult, Failure } from './results.ts';

export type Thresholds = {
  /** Max allowed drop in pass rate, in percentage points (0 = no drop allowed). */
  maxPassRateDropPts: number;
  /** Absolute budgets for the candidate run. */
  maxTotalCostUsd: number;
  maxP95LatencyMs: number;
  /** Relative budgets vs the baseline run, in percent. */
  maxCostIncreasePct: number;
  maxP95LatencyIncreasePct: number;
};

export type BaselineCase = { pass: boolean; latencyMs: number; costUsd: number };
export type Baseline = { promptId: string; cases: Record<string, BaselineCase> };

export type Check = { name: string; ok: boolean; detail: string };
export type CaseChange = { id: string; description: string; failures: Failure[]; error?: string };
export type RunStats = { cases: number; passed: number; passRate: number; totalCostUsd: number; p95LatencyMs: number };

export type GateReport = {
  verdict: 'PASS' | 'BLOCK';
  checks: Check[];
  newFailures: CaseChange[];
  errors: CaseChange[];
  missingCases: string[];
  fixedCases: string[];
  addedCases: string[];
  stillFailing: string[];
  stats: { baseline: RunStats; candidate: RunStats };
  prompt: { baseline: string; candidate: string };
};

/** Nearest-rank p95. */
export function p95(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1];
}

export function statsOf(rows: BaselineCase[]): RunStats {
  const passed = rows.filter((r) => r.pass).length;
  return {
    cases: rows.length,
    passed,
    passRate: rows.length ? passed / rows.length : 0,
    totalCostUsd: rows.reduce((sum, r) => sum + r.costUsd, 0),
    p95LatencyMs: p95(rows.map((r) => r.latencyMs)),
  };
}

function budgetsOf(rows: BaselineCase[]): Pick<RunStats, 'totalCostUsd' | 'p95LatencyMs'> {
  const { totalCostUsd, p95LatencyMs } = statsOf(rows);
  return { totalCostUsd, p95LatencyMs };
}

export function toBaseline(promptId: string, cases: CaseResult[]): Baseline {
  if (cases.length === 0) throw new Error('Refusing to write an empty baseline');
  if (cases.some((c) => c.error)) throw new Error('Refusing to write a baseline from a run with provider errors');
  const sorted = [...cases].sort((a, b) => a.id.localeCompare(b.id));
  return {
    promptId,
    cases: Object.fromEntries(sorted.map((c) => [c.id, { pass: c.pass, latencyMs: c.latencyMs, costUsd: c.costUsd }])),
  };
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const usd = (x: number) => `$${x.toFixed(4)}`;
const signed = (x: number) => (x < 0 ? `${x.toFixed(1)}%` : `+${Math.abs(x).toFixed(1)}%`);
const growth = (from: number, to: number) => (from > 0 ? ((to - from) / from) * 100 : 0);
const EPS = 1e-9;

export function evaluateGate(baseline: Baseline, candidate: CaseResult[], t: Thresholds, promptId = ''): GateReport {
  const byId = new Map(candidate.map((c) => [c.id, c]));
  const baseIds = Object.keys(baseline.cases);
  const change = (c: CaseResult): CaseChange => ({
    id: c.id,
    description: c.description,
    failures: c.failures,
    ...(c.error ? { error: c.error } : {}),
  });

  const errors = candidate.filter((c) => c.error).map(change);
  const missingCases = baseIds.filter((id) => !byId.has(id));
  const addedCases = candidate.filter((c) => !(c.id in baseline.cases)).map((c) => c.id);
  const newFailures = candidate.filter((c) => !c.error && !c.pass && baseline.cases[c.id]?.pass === true).map(change);
  const fixedCases = candidate.filter((c) => c.pass && baseline.cases[c.id]?.pass === false).map((c) => c.id);
  const stillFailing = candidate
    .filter((c) => !c.error && !c.pass && baseline.cases[c.id]?.pass === false)
    .map((c) => c.id);

  const base = statsOf(Object.values(baseline.cases));
  // Errored cases count as failures for the pass rate, but carry no real cost or latency.
  const cand = { ...statsOf(candidate), ...budgetsOf(candidate.filter((c) => !c.error)) };
  const dropPts = (base.passRate - cand.passRate) * 100;
  const costGrowth = growth(base.totalCostUsd, cand.totalCostUsd);
  const latGrowth = growth(base.p95LatencyMs, cand.p95LatencyMs);

  const checks: Check[] = [
    { name: 'Candidate produced results', ok: cand.cases > 0, detail: `${cand.cases} case(s) evaluated` },
    {
      name: 'No provider errors / missing recordings',
      ok: errors.length === 0,
      detail: errors.length ? `${errors.length} case(s): ${errors.map((e) => e.id).join(', ')}` : 'none',
    },
    {
      name: 'No baseline case removed',
      ok: missingCases.length === 0,
      detail: missingCases.length ? `missing: ${missingCases.join(', ')}` : `all ${baseIds.length} baseline cases present`,
    },
    {
      name: 'No new failing case',
      ok: newFailures.length === 0,
      detail: newFailures.length ? newFailures.map((c) => c.id).join(', ') : 'none',
    },
    {
      name: 'Pass rate vs baseline',
      ok: cand.cases > 0 && dropPts <= t.maxPassRateDropPts + EPS,
      detail: `${pct(cand.passRate)} vs ${pct(base.passRate)} (max drop ${t.maxPassRateDropPts} pts)`,
    },
    {
      name: 'Total cost budget',
      ok: cand.totalCostUsd <= t.maxTotalCostUsd + EPS && costGrowth <= t.maxCostIncreasePct + EPS,
      detail: `${usd(cand.totalCostUsd)} vs ${usd(base.totalCostUsd)} (${signed(costGrowth)}; limits ${usd(t.maxTotalCostUsd)}, +${t.maxCostIncreasePct}%)`,
    },
    {
      name: 'p95 latency budget',
      ok: cand.p95LatencyMs <= t.maxP95LatencyMs && latGrowth <= t.maxP95LatencyIncreasePct + EPS,
      detail: `${cand.p95LatencyMs} ms vs ${base.p95LatencyMs} ms (${signed(latGrowth)}; limits ${t.maxP95LatencyMs} ms, +${t.maxP95LatencyIncreasePct}%)`,
    },
  ];

  return {
    verdict: checks.every((c) => c.ok) ? 'PASS' : 'BLOCK',
    checks,
    newFailures,
    errors,
    missingCases,
    fixedCases,
    addedCases,
    stillFailing,
    stats: { baseline: base, candidate: cand },
    prompt: { baseline: baseline.promptId, candidate: promptId },
  };
}
