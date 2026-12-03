// Normalizes a Promptfoo results file (promptfoo eval -o out/results.json) into one row per case.

export type Failure = { metric: string; reason: string };

export type CaseResult = {
  id: string;
  description: string;
  pass: boolean;
  /** Provider or evaluator error (e.g. MISSING_RECORDING). Distinct from failed assertions. */
  error?: string;
  failures: Failure[];
  latencyMs: number;
  costUsd: number;
};

/** promptId: Promptfoo's SHA-256 of the prompt template, shortened. */
export type RunResults = { promptId: string; cases: CaseResult[] };

type PromptfooAssertion = { pass: boolean; reason?: string; assertion?: { type?: string; metric?: string } };
type PromptfooRow = {
  vars?: Record<string, unknown>;
  testCase?: { description?: string };
  success: boolean;
  failureReason?: number;
  error?: string | null;
  response?: { error?: string };
  latencyMs?: number;
  cost?: number;
  gradingResult?: { componentResults?: PromptfooAssertion[] } | null;
};

const FAILURE_REASON_ERROR = 2; // promptfoo ResultFailureReason.ERROR

export function parsePromptfooResults(file: unknown): RunResults {
  const root = file as { results?: { results?: PromptfooRow[]; prompts?: { id?: string }[] } };
  const rows = root?.results?.results;
  if (!Array.isArray(rows)) throw new Error('Not a Promptfoo results file: missing results.results[]');

  const cases = rows.map((row, i): CaseResult => {
    const id = typeof row.vars?.id === 'string' ? row.vars.id : `test-${i}`;
    const providerError = row.response?.error ?? (row.failureReason === FAILURE_REASON_ERROR ? row.error : undefined);
    const failures = (row.gradingResult?.componentResults ?? [])
      .filter((c) => !c.pass)
      .map((c) => ({ metric: c.assertion?.metric ?? c.assertion?.type ?? 'assertion', reason: c.reason ?? '' }));
    return {
      id,
      description: row.testCase?.description ?? id,
      pass: row.success && !providerError,
      ...(providerError ? { error: String(providerError) } : {}),
      failures,
      latencyMs: row.latencyMs ?? 0,
      costUsd: row.cost ?? 0,
    };
  });

  const ids = cases.map((c) => c.id);
  const dup = ids.find((id, i) => ids.indexOf(id) !== i);
  if (dup) throw new Error(`Duplicate case id "${dup}" in results; every case needs a unique vars.id`);

  return { promptId: (root.results?.prompts?.[0]?.id ?? 'unknown').slice(0, 16), cases };
}
