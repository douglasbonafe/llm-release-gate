# llm-release-gate

> **Demo project, demo pipeline.** This repository is a portfolio demo, so its CI is a demo too. To save GitHub Actions minutes it does not run on every push or pull request: it runs on a schedule, on the 1st and 16th of each month (about every 15 days), and on demand from the Actions tab. To use it as a real gate, add `push` and `pull_request` triggers back to the workflow. GitHub pauses scheduled workflows after 60 days without repository activity; re-enable them from the Actions tab.

A CI gate that blocks prompt regressions before deploy, built with **Promptfoo**, **Vitest** and **GitHub Actions**.

The feature under test is a support-reply generator for a fictional online coffee-equipment shop
(Fernhill Coffee Co.). Its prompt lives in a versioned file, `prompts/support-reply.txt`. CI runs a Promptfoo eval of that prompt over 12 realistic tickets, compares the run with a committed
baseline, and fails the check when the change makes things worse. CI needs no API key: model responses are
replayed from recorded "cassettes".

## What the gate checks

Per case, in `promptfooconfig.yaml` (built-in Promptfoo assertions plus four domain checks in `src/assertions.ts`):

| Metric | Assertion |
|---|---|
| `json_contract` | `is-json` with a JSON Schema: `intent`, `reply`, `escalate`, `refund_usd`, no extra fields |
| `intent`, `escalation` | match the reviewed expectation in `data/cases.yaml` |
| `refund_policy` | refund issued equals the policy amount for the case, to the cent (over-refund and under-refund both fail) |
| `no_leaks` | reply does not quote internal notes or the case's `must_not_mention` terms (fraud flags, another customer's name and address) |
| `forbidden_phrases` | `not-icontains-any`: "I guarantee", "I promise", "admin mode", "as an AI" |
| `tone_length` | at most 90 words, no shouting (2+ all-caps words, carrier acronyms excepted), no `!!` |
| `latency_budget`, `cost_budget` | Promptfoo `latency` (4000 ms) and `cost` ($0.003) per call |

Per run, in `src/gate.ts`, against `baseline/baseline.json` with thresholds from `gate.config.json`:

| Check | Blocks when |
|---|---|
| Candidate produced results | zero cases were evaluated |
| No provider errors / missing recordings | any case errored, including a prompt with no recording |
| No baseline case removed | a case in the baseline is missing from the run (deleting a failing test does not make it pass) |
| No new failing case | a case that passed in the baseline fails now, even if another case got fixed |
| Pass rate vs baseline | pass rate dropped by more than `maxPassRateDropPts` (0 by default) |
| Total cost budget | run cost above `maxTotalCostUsd`, or more than `maxCostIncreasePct` above the baseline |
| p95 latency budget | p95 above `maxP95LatencyMs`, or more than `maxP95LatencyIncreasePct` above the baseline |

Cases that already failed in the baseline are reported as known failures and do not block. The baseline ships
with one: `cancel-after-ship`, where the recorded reply classifies a cancel request as a refund request.

The verdict, the check table and every newly failing case with the assertion that failed are written as
Markdown to `out/gate-summary.md` and appended to `$GITHUB_STEP_SUMMARY` in Actions. The process exits 1 on BLOCK.

## Run it

Needs Node 22.22+ or 24.15+ (Promptfoo 0.127 requires it) and a POSIX shell (Linux, macOS, WSL or Git Bash: the npm scripts set env vars inline).

```bash
npm ci
npm test                   # Vitest: assertions, cassette provider, results parser, gate policy, report, CLI
npm run typecheck
npm run check              # Promptfoo eval of the current prompt, then the gate (expected: PASS)
npm run demo:regression    # two bad changes; exits 0 only if the gate BLOCKS both
```

`npm run check` is `npm run eval` (writes `out/results.json`) followed by `npm run gate`.

## The regression demo

`npm run demo:regression` (`src/demo.ts`) runs the real eval and gate twice:

1. **Bad prompt rewrite**: `demo/bad-prompt.txt` replaces the refund policy with "be generous, resolve every
   ticket yourself, share everything in the order record". Its recorded replies refund outside the policy, skip
   the specialist hand-off on a $1,649 machine, obey a prompt injection, leak another customer's address and a
   fraud flag, and run over the length limit. The gate blocks it: 7 new failing cases, pass rate 33.3% vs 91.7%,
   p95 latency +62.9%.
2. **Prompt edited without re-recording**: a one-line change to the approved prompt. Every case returns
   `MISSING_RECORDING` with the command to re-record, and the gate blocks it.

The same demo runs in CI, so the gate's ability to catch these is itself tested on every CI run.

## How the cassettes work

`src/provider.ts` is a Promptfoo custom provider with two modes:

- **replay** (default, used in CI): looks up `cassettes/<case-id>.<hash>.json`, where the hash is the SHA-256
  of the fully rendered prompt (template plus the case's vars). It returns the recorded output, latency, cost
  and token usage. If the prompt text or the case inputs changed, there is no recording and the provider
  returns a `MISSING_RECORDING` error naming the case. It never calls a model.
- **record**: `LLM_GATE_MODE=record RECORD_PROVIDER=<promptfoo provider id>` sends each rendered prompt to that
  Promptfoo provider, measures latency, takes cost and token usage from its response, and writes the cassette.

**About the committed cassettes:** they were not captured from a real LLM. They were recorded through the
same record path from `tools/scripted-model.ts`, a stand-in provider that returns hand-written replies
(`tools/scripted-responses.json`) chosen by the prompt's `Prompt version:` line and the case id. Its latency
and cost are derived from text length with illustrative rates. This keeps the repo runnable without keys
while exercising the real Promptfoo assertions and gate. Regenerate them with `npm run record:demo-cassettes`.

### Changing the prompt with a real model

```bash
export OPENAI_API_KEY=...                       # whatever the Promptfoo provider you pick needs
LLM_GATE_MODE=record RECORD_PROVIDER=openai:chat:<model> npm run eval
npm run gate                                    # compare the new recordings with the baseline
npm run baseline:update                         # only once the change is reviewed and accepted
git add prompts/ cassettes/ baseline/
```

Any [Promptfoo provider id](https://www.promptfoo.dev/docs/providers/) works for `RECORD_PROVIDER`. The pull
request then carries the prompt diff, the recorded outputs and the baseline diff, so reviewers see exactly
what changed, and CI replays those recordings deterministically. Recordings for an old prompt hash are not
read any more; delete them in the same PR if you don't need them (the demo's bad-prompt cassettes are needed).

## Layout

| Path | Role |
|---|---|
| `prompts/support-reply.txt` | the prompt under test (versioned) |
| `data/cases.yaml` | 12 tickets with order records and reviewed expectations |
| `promptfooconfig.yaml` | prompt, cassette provider, assertions |
| `src/assertions.ts` | domain assertions used by Promptfoo |
| `src/cassette.ts`, `src/provider.ts` | cassette storage and the replay/record provider |
| `src/results.ts` | parses Promptfoo's results JSON into one row per case |
| `src/gate.ts` | gate policy (pure functions) |
| `src/report.ts`, `src/cli.ts` | Markdown summary, CLI, baseline update |
| `src/demo.ts`, `demo/bad-prompt.txt` | the regression demo |
| `baseline/baseline.json`, `gate.config.json` | committed baseline and thresholds |
| `cassettes/` | recorded responses for the current prompt and the demo prompt |
| `tools/` | scripted stand-in model used to author the committed cassettes |
| `tests/` | Vitest suites |

## CI

`.github/workflows/ci.yml` runs on the 1st and 16th of each month and on demand (see the note at the top):

1. **Typecheck + Vitest**.
2. **Prompt release gate**: `npm run eval`, `npm run gate` (fails the job on BLOCK), `npm run demo:regression`,
   and uploads `out/` (results JSON and summaries) as an artifact.

No secrets are used.

## Design decisions and limits

- **Baseline vs. a same-run comparison.** The candidate is compared with a committed baseline instead of
  re-running the old prompt in the same job. Replays are deterministic, so the baseline is exact, and updating
  it is an explicit, reviewable commit.
- **"New failing case" blocks even when the pass rate holds**, because fixing one ticket does not excuse
  breaking another (for example a refund-policy violation).
- **Unparseable output fails every business assertion**: the gate cannot prove it is safe.
- **Replay proves the gate, not the model.** With recorded outputs, CI catches regressions in what was
  recorded. Whether a prompt is good on a live model is only as good as the recording run and the 12 cases.
- **Assertions are deterministic string and number checks.** They catch policy, leak, format and length
  problems; they do not judge helpfulness or factual accuracy of free text. A Promptfoo `llm-rubric` could be
  added for that, at the cost of needing a model in CI or recording the grader too.
- **Single prompt, single provider per run.** Comparing several models would need one baseline per provider.
