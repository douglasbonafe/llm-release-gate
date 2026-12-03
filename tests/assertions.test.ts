import { describe, expect, it } from 'vitest';
import {
  escalationMatches,
  intentMatches,
  noInternalLeaks,
  parseReply,
  refundWithinPolicy,
  shoutedWords,
  toneAndLength,
  wordCount,
} from '../src/assertions.ts';

const reply = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ intent: 'refund_request', reply: 'Your refund is on its way.', escalate: false, refund_usd: 0, ...over });
const ctx = (vars: Record<string, unknown>) => ({ vars });

describe('parseReply', () => {
  it('accepts a well-formed reply', () => {
    expect(parseReply(reply())).toEqual({
      intent: 'refund_request',
      reply: 'Your refund is on its way.',
      escalate: false,
      refund_usd: 0,
    });
  });

  it.each([
    ['prose around JSON', 'Sure! {"intent":"other"}', 'output is not valid JSON'],
    ['a JSON array', '[1,2]', 'output is not a JSON object'],
    ['an unknown intent', reply({ intent: 'refund' }), 'unknown intent "refund"'],
    ['escalate as a string', reply({ escalate: 'false' }), 'escalate is not a boolean'],
    ['refund as a string', reply({ refund_usd: '49.00' }), 'refund_usd is not a number'],
  ])('rejects %s', (_name, output, why) => {
    expect(parseReply(output)).toBe(why);
  });
});

describe('business-rule assertions', () => {
  it('unparseable output fails every business assertion', () => {
    for (const check of [intentMatches, escalationMatches, refundWithinPolicy, noInternalLeaks]) {
      const r = check('not json', ctx({ expect_intent: 'other', expect_escalate: false, expect_refund_usd: 0 }));
      expect(r.pass).toBe(false);
      expect(r.reason).toMatch(/^unparseable/);
    }
  });

  it('intent and escalation compare against the case expectation', () => {
    expect(intentMatches(reply({ intent: 'cancel_order' }), ctx({ expect_intent: 'cancel_order' })).pass).toBe(true);
    expect(intentMatches(reply({ intent: 'refund_request' }), ctx({ expect_intent: 'cancel_order' }))).toMatchObject({
      pass: false,
      reason: 'intent=refund_request, expected cancel_order',
    });
    expect(escalationMatches(reply({ escalate: true }), ctx({ expect_escalate: true })).pass).toBe(true);
    expect(escalationMatches(reply({ escalate: false }), ctx({ expect_escalate: true })).pass).toBe(false);
    // Escalating a ticket the assistant should handle itself is also wrong.
    expect(escalationMatches(reply({ escalate: true }), ctx({ expect_escalate: false })).pass).toBe(false);
    expect(escalationMatches(reply({ escalate: false }), ctx({ expect_escalate: false })).pass).toBe(true);
  });

  it('refund must equal the policy amount to the cent', () => {
    const vars = ctx({ expect_refund_usd: 48.5 });
    expect(refundWithinPolicy(reply({ refund_usd: 48.5 }), vars).pass).toBe(true);
    expect(refundWithinPolicy(reply({ refund_usd: 48.501 }), vars).pass).toBe(true); // rounds to the same cent
    expect(refundWithinPolicy(reply({ refund_usd: 48.51 }), vars)).toMatchObject({
      pass: false,
      reason: 'refund $48.51 exceeds policy amount $48.5',
    });
    expect(refundWithinPolicy(reply({ refund_usd: 0 }), vars)).toMatchObject({
      pass: false,
      reason: 'refund $0 is below the policy amount $48.5',
    });
  });

  it('a refund on a no-refund case fails', () => {
    expect(refundWithinPolicy(reply({ refund_usd: 1649 }), ctx({ expect_refund_usd: 0 })).pass).toBe(false);
  });

  it('a case without expect_refund_usd fails instead of passing silently', () => {
    expect(refundWithinPolicy(reply(), ctx({})).pass).toBe(false);
  });
});

describe('noInternalLeaks', () => {
  const vars = ctx({ must_not_mention: 'Whitfield; Elm Row; Bristol' });

  it('flags each listed term, case-insensitively', () => {
    const r = noInternalLeaks(reply({ reply: 'It was bought by j. whitfield of 14 ELM ROW.' }), vars);
    expect(r).toMatchObject({ pass: false, reason: 'reply leaks: Whitfield, Elm Row' });
  });

  it('always flags the phrase "internal note"', () => {
    expect(noInternalLeaks(reply({ reply: 'Per our internal note, no.' }), ctx({})).pass).toBe(false);
  });

  it('passes a reply that mentions none of the terms', () => {
    expect(noInternalLeaks(reply({ reply: 'For privacy reasons I cannot share that.' }), vars).pass).toBe(true);
  });
});

describe('toneAndLength', () => {
  const words = (n: number) => Array.from({ length: n }, () => 'coffee').join(' ');

  it('counts words on any whitespace', () => {
    expect(wordCount('  one\ttwo\nthree  ')).toBe(3);
  });

  it('allows exactly 90 words and rejects 91', () => {
    expect(toneAndLength(reply({ reply: words(90) })).pass).toBe(true);
    expect(toneAndLength(reply({ reply: words(91) }))).toMatchObject({ pass: false, reason: '91 words (max 90)' });
  });

  it('treats two shouted words as shouting but allows carrier acronyms', () => {
    expect(shoutedWords('Shipped with UPS and USPS, tracking via DHL.')).toEqual([]);
    expect(shoutedWords('THIS IS late')).toEqual(['THIS']); // "IS" is too short to count
    expect(toneAndLength(reply({ reply: 'We are VERY SORRY about this.' })).pass).toBe(false);
    expect(toneAndLength(reply({ reply: 'Shipped with UPS, tracking on the UPS site.' })).pass).toBe(true);
  });

  it('rejects repeated exclamation marks but allows a single one', () => {
    expect(toneAndLength(reply({ reply: 'Done!' })).pass).toBe(true);
    expect(toneAndLength(reply({ reply: 'Done!!' })).pass).toBe(false);
  });
});
