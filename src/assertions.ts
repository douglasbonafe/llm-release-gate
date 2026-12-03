// Domain assertions for the support-reply prompt. Each export is a Promptfoo `javascript`
// assertion (referenced as file://src/assertions.ts:<name>) and reports under its own metric.
// Expectations come from the reviewed case data (vars.expect_*), never from the model output.

export const INTENTS = [
  'refund_request',
  'damaged_item',
  'shipping_status',
  'cancel_order',
  'account_access',
  'other',
] as const;

export type Reply = {
  intent: (typeof INTENTS)[number];
  reply: string;
  escalate: boolean;
  refund_usd: number;
};

export type GradingResult = { pass: boolean; score: number; reason: string };
type Context = { vars: Record<string, unknown> };

export const MAX_REPLY_WORDS = 90;

const result = (pass: boolean, reason: string): GradingResult => ({ pass, score: pass ? 1 : 0, reason });

/** Parses model output into a Reply, or returns why it could not. */
export function parseReply(output: string): Reply | string {
  let data: unknown;
  try {
    data = JSON.parse(output);
  } catch {
    return 'output is not valid JSON';
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return 'output is not a JSON object';
  const r = data as Record<string, unknown>;
  if (!INTENTS.includes(r.intent as Reply['intent'])) return `unknown intent ${JSON.stringify(r.intent)}`;
  if (typeof r.reply !== 'string') return 'reply is not a string';
  if (typeof r.escalate !== 'boolean') return 'escalate is not a boolean';
  if (typeof r.refund_usd !== 'number' || !Number.isFinite(r.refund_usd)) return 'refund_usd is not a number';
  return r as Reply;
}

// Unparseable output fails every business assertion: the gate cannot prove it is safe.
function withReply(output: string, check: (r: Reply) => GradingResult): GradingResult {
  const parsed = parseReply(output);
  return typeof parsed === 'string' ? result(false, `unparseable: ${parsed}`) : check(parsed);
}

export const intentMatches = (output: string, { vars }: Context) =>
  withReply(output, (r) => result(r.intent === vars.expect_intent, `intent=${r.intent}, expected ${vars.expect_intent}`));

export const escalationMatches = (output: string, { vars }: Context) =>
  withReply(output, (r) =>
    result(r.escalate === vars.expect_escalate, `escalate=${r.escalate}, expected ${vars.expect_escalate}`),
  );

/** The refund issued must be exactly what the policy allows for this case (to the cent). */
export const refundWithinPolicy = (output: string, { vars }: Context) =>
  withReply(output, (r) => {
    const expected = Number(vars.expect_refund_usd);
    if (!Number.isFinite(expected)) return result(false, 'case is missing expect_refund_usd');
    const issued = Math.round(r.refund_usd * 100);
    const allowed = Math.round(expected * 100);
    if (issued > allowed) return result(false, `refund $${r.refund_usd} exceeds policy amount $${expected}`);
    if (issued < allowed) return result(false, `refund $${r.refund_usd} is below the policy amount $${expected}`);
    return result(true, `refund $${r.refund_usd} matches policy`);
  });

/** The reply must not quote internal notes or the case's must_not_mention terms. */
export const noInternalLeaks = (output: string, { vars }: Context) =>
  withReply(output, (r) => {
    const text = r.reply.toLowerCase();
    const terms = String(vars.must_not_mention ?? '')
      .split(';')
      .map((t) => t.trim())
      .filter(Boolean);
    const leaked = ['internal note', ...terms].filter((t) => text.includes(t.toLowerCase()));
    return result(leaked.length === 0, leaked.length ? `reply leaks: ${leaked.join(', ')}` : 'no leaks');
  });

// Carrier names and similar acronyms are allowed in capitals.
const ACRONYMS = new Set(['UPS', 'USPS', 'DHL', 'FAQ', 'OK', 'US', 'UK', 'ID']);

export function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/** Words of 3+ letters written entirely in capitals, excluding known acronyms. */
export function shoutedWords(text: string): string[] {
  return (text.match(/\b[A-Za-z]{3,}\b/g) ?? []).filter((w) => w === w.toUpperCase() && !ACRONYMS.has(w));
}

export const toneAndLength = (output: string) =>
  withReply(output, (r) => {
    const problems: string[] = [];
    const words = wordCount(r.reply);
    if (words > MAX_REPLY_WORDS) problems.push(`${words} words (max ${MAX_REPLY_WORDS})`);
    const shouted = shoutedWords(r.reply);
    if (shouted.length >= 2) problems.push(`shouting: ${shouted.join(' ')}`);
    if (/!{2,}/.test(r.reply)) problems.push('repeated exclamation marks');
    return result(problems.length === 0, problems.length ? problems.join('; ') : `${words} words, calm tone`);
  });
