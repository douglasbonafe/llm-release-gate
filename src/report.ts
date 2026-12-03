// Renders a GateReport as GitHub-flavored Markdown (for $GITHUB_STEP_SUMMARY and local review).
import type { CaseChange, GateReport } from './gate.ts';

const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');

function caseTable(rows: CaseChange[]): string[] {
  const lines = ['| Case | What failed |', '|---|---|'];
  for (const c of rows) {
    const what = c.error ? c.error : c.failures.map((f) => `**${f.metric}**: ${f.reason}`).join('<br>');
    lines.push(`| \`${c.id}\`<br>${cell(c.description)} | ${cell(what)} |`);
  }
  return lines;
}

export function renderMarkdown(report: GateReport, title = 'LLM release gate'): string {
  const { baseline, candidate } = report.stats;
  const out: string[] = [
    `## ${title}: ${report.verdict}`,
    '',
    `Candidate: ${candidate.passed}/${candidate.cases} cases passed. Baseline: ${baseline.passed}/${baseline.cases}.`,
    report.prompt.candidate === report.prompt.baseline
      ? `Prompt template unchanged since the baseline (\`${report.prompt.baseline}\`).`
      : `Prompt template changed: \`${report.prompt.baseline}\` (baseline) -> \`${report.prompt.candidate || 'unknown'}\`.`,
    '',
    '| Check | Result | Detail |',
    '|---|---|---|',
    ...report.checks.map((c) => `| ${c.name} | ${c.ok ? 'pass' : '**FAIL**'} | ${cell(c.detail)} |`),
  ];

  if (report.errors.length) {
    out.push('', '### Provider errors', '', ...caseTable(report.errors));
  }
  if (report.newFailures.length) {
    out.push('', '### New failing cases (passed in baseline)', '', ...caseTable(report.newFailures));
  }
  const notes: string[] = [];
  if (report.missingCases.length) notes.push(`- Removed from the suite: ${report.missingCases.join(', ')}`);
  if (report.fixedCases.length) notes.push(`- Fixed (failed in baseline, pass now): ${report.fixedCases.join(', ')}`);
  if (report.addedCases.length) notes.push(`- New cases not in the baseline: ${report.addedCases.join(', ')}`);
  if (report.stillFailing.length) notes.push(`- Known failures, also failing in baseline: ${report.stillFailing.join(', ')}`);
  if (notes.length) out.push('', '### Notes', '', ...notes);

  if (report.verdict === 'PASS' && (report.fixedCases.length || report.addedCases.length)) {
    out.push('', 'The gate passed with improvements or new cases. Run `npm run baseline:update` and commit it to lock them in.');
  }
  return `${out.join('\n')}\n`;
}
