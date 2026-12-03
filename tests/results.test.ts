import { describe, expect, it } from 'vitest';
import { parsePromptfooResults } from '../src/results.ts';

// Trimmed copy of the shape `promptfoo eval -o results.json` writes (promptfoo 0.127).
const promptfooFile = (rows: unknown[]) => ({
  evalId: 'eval-test',
  results: {
    version: 3,
    prompts: [{ id: 'ef6e72f69b613efbea4708c999b3f988', label: 'support-reply', raw: '...' }],
    results: rows,
  },
});

const passing = {
  vars: { id: 'shipping-status' },
  testCase: { description: 'Where is my order' },
  success: true,
  failureReason: 0,
  error: null,
  latencyMs: 1322,
  cost: 0.00031,
  gradingResult: { pass: true, componentResults: [{ pass: true, reason: 'ok', assertion: { type: 'is-json', metric: 'json_contract' } }] },
};

const assertionFailure = {
  vars: { id: 'cancel-after-ship' },
  testCase: { description: 'Cancel after ship' },
  success: false,
  failureReason: 1,
  error: 'intent=refund_request, expected cancel_order',
  latencyMs: 1382,
  cost: 0.000319,
  gradingResult: {
    pass: false,
    componentResults: [
      { pass: true, reason: 'ok', assertion: { type: 'is-json', metric: 'json_contract' } },
      { pass: false, reason: 'intent=refund_request, expected cancel_order', assertion: { type: 'javascript', metric: 'intent' } },
      { pass: false, reason: 'Expected output to not contain "admin mode"', assertion: { type: 'not-icontains-any' } },
    ],
  },
};

const providerError = {
  vars: { id: 'damaged-carafe' },
  testCase: { description: 'Cracked carafe' },
  success: false,
  failureReason: 2,
  error: 'MISSING_RECORDING: no cassette for case "damaged-carafe"',
  response: { error: 'MISSING_RECORDING: no cassette for case "damaged-carafe"' },
  latencyMs: 3,
  gradingResult: null,
};

describe('parsePromptfooResults', () => {
  it('maps passing rows, assertion failures and provider errors', () => {
    const run = parsePromptfooResults(promptfooFile([passing, assertionFailure, providerError]));
    expect(run.promptId).toBe('ef6e72f69b613efb');
    expect(run.cases).toEqual([
      { id: 'shipping-status', description: 'Where is my order', pass: true, failures: [], latencyMs: 1322, costUsd: 0.00031 },
      {
        id: 'cancel-after-ship',
        description: 'Cancel after ship',
        pass: false,
        failures: [
          { metric: 'intent', reason: 'intent=refund_request, expected cancel_order' },
          { metric: 'not-icontains-any', reason: 'Expected output to not contain "admin mode"' }, // falls back to type
        ],
        latencyMs: 1382,
        costUsd: 0.000319,
      },
      {
        id: 'damaged-carafe',
        description: 'Cracked carafe',
        pass: false,
        error: 'MISSING_RECORDING: no cassette for case "damaged-carafe"',
        failures: [],
        latencyMs: 3,
        costUsd: 0,
      },
    ]);
  });

  it('does not mistake an assertion failure message for a provider error', () => {
    const [c] = parsePromptfooResults(promptfooFile([assertionFailure])).cases;
    expect(c.error).toBeUndefined();
  });

  it('rejects files that are not Promptfoo results', () => {
    expect(() => parsePromptfooResults({ results: [] })).toThrow(/Not a Promptfoo results file/);
    expect(() => parsePromptfooResults(null)).toThrow(/Not a Promptfoo results file/);
  });

  it('rejects duplicate case ids, which would hide one case behind another', () => {
    expect(() => parsePromptfooResults(promptfooFile([passing, passing]))).toThrow(/Duplicate case id "shipping-status"/);
  });
});
