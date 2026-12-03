// Regression demo: runs the real Promptfoo eval + gate on two bad changes and checks that the
// gate BLOCKS both. Exits 0 when both are blocked, 1 if either slips through.
//   1. demo/bad-prompt.txt: a "be generous, resolve everything" rewrite with recorded responses.
//   2. an edit to the approved prompt that was never re-recorded (MISSING_RECORDING).
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { DEFAULTS, runGate } from './cli.ts';

type Scenario = { name: string; prompt: string; expect: (checks: string[]) => boolean };

function evalPrompt(promptFile: string, output: string): void {
  const r = spawnSync(
    'npx',
    ['promptfoo', 'eval', '-c', 'promptfooconfig.yaml', '--prompts', promptFile, '--no-cache', '--no-write', '--no-table', '-o', output],
    {
      stdio: ['ignore', 'ignore', 'inherit'],
      shell: process.platform === 'win32',
      env: { ...process.env, LLM_GATE_MODE: 'replay', PROMPTFOO_FAILED_TEST_EXIT_CODE: '0' },
    },
  );
  if (r.status !== 0) throw new Error(`promptfoo eval exited with ${r.status} for ${promptFile}`);
}

mkdirSync('out', { recursive: true });
const unrecorded = 'out/unrecorded-prompt.txt';
writeFileSync(
  unrecorded,
  readFileSync('prompts/support-reply.txt', 'utf8').replace('Keep the reply under 90 words.', 'Keep the reply under 120 words.'),
);

const scenarios: Scenario[] = [
  {
    name: 'Bad prompt rewrite (demo/bad-prompt.txt)',
    prompt: 'demo/bad-prompt.txt',
    expect: (failed) => failed.includes('No new failing case') && failed.includes('Pass rate vs baseline'),
  },
  {
    name: 'Prompt edited without re-recording',
    prompt: unrecorded,
    expect: (failed) => failed.includes('No provider errors / missing recordings'),
  },
];

let ok = true;
scenarios.forEach((s, i) => {
  const results = `out/demo-${i + 1}-results.json`;
  evalPrompt(s.prompt, results);
  const { report, markdown } = runGate({
    ...DEFAULTS,
    results,
    summary: `out/demo-${i + 1}-summary.md`,
    title: `Demo ${i + 1} (expected to BLOCK): ${s.name}`,
  });
  console.log(markdown);
  const failed = report.checks.filter((c) => !c.ok).map((c) => c.name);
  const blocked = report.verdict === 'BLOCK' && s.expect(failed);
  console.log(blocked ? `-> blocked as expected (${failed.join('; ')})\n` : `-> NOT blocked as expected\n`);
  ok &&= blocked;
});

console.log(ok ? 'Demo OK: the gate blocked both bad changes.' : 'Demo FAILED: a bad change got through the gate.');
process.exit(ok ? 0 : 1);
