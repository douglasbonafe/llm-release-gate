import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cassetteKey, cassettePath, CassetteMismatchError, readCassette, writeCassette, type Cassette } from '../src/cassette.ts';
import CassetteProvider from '../src/provider.ts';

const PROMPT = 'Prompt version: test/v1\nOrder record:\nFH-1\nCustomer ticket:\nWhere is it?';

let dir: string;
const env = { ...process.env };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cassettes-'));
  process.env.LLM_GATE_CASSETTE_DIR = dir;
  delete process.env.LLM_GATE_MODE;
  delete process.env.RECORD_PROVIDER;
});
afterEach(() => {
  process.env = { ...env };
});

const cassette = (over: Partial<Cassette> = {}): Cassette => ({
  key: cassetteKey(PROMPT),
  caseId: 'shipping-status',
  recordedWith: 'test',
  recordedAt: '2026-11-20T00:00:00.000Z',
  prompt: PROMPT,
  output: '{"intent":"shipping_status"}',
  latencyMs: 812,
  costUsd: 0.0002,
  tokenUsage: { prompt: 100, completion: 20, total: 120 },
  ...over,
});

describe('cassetteKey', () => {
  it('is the SHA-256 of the rendered prompt', () => {
    expect(cassetteKey(PROMPT)).toBe(createHash('sha256').update(PROMPT).digest('hex'));
  });

  it('changes when a single character of the prompt changes', () => {
    expect(cassetteKey(PROMPT.replace('FH-1', 'FH-2'))).not.toBe(cassetteKey(PROMPT));
  });

  it('ignores CRLF vs LF line endings', () => {
    expect(cassetteKey(PROMPT.replace(/\n/g, '\r\n'))).toBe(cassetteKey(PROMPT));
  });
});

describe('cassette files', () => {
  it('round-trips through a readable file name', () => {
    const file = writeCassette(dir, cassette());
    expect(file).toBe(join(dir, `shipping-status.${cassetteKey(PROMPT).slice(0, 16)}.json`));
    expect(readCassette(dir, 'shipping-status', cassetteKey(PROMPT))).toEqual(cassette());
  });

  it('returns null when no recording exists', () => {
    expect(readCassette(dir, 'shipping-status', cassetteKey(PROMPT))).toBeNull();
  });

  it('refuses a file whose stored key does not match (hand-edited or truncated-hash collision)', () => {
    const key = cassetteKey(PROMPT);
    writeFileSync(cassettePath(dir, 'shipping-status', key), JSON.stringify(cassette({ key: `${key.slice(0, 16)}ffff` })));
    expect(() => readCassette(dir, 'shipping-status', key)).toThrow(CassetteMismatchError);
  });
});

describe('CassetteProvider replay (default mode)', () => {
  it('returns the recorded output, latency, cost and token usage', async () => {
    writeCassette(dir, cassette());
    const res = await new CassetteProvider().callApi(PROMPT, { vars: { id: 'shipping-status' } });
    expect(res).toMatchObject({
      output: '{"intent":"shipping_status"}',
      latencyMs: 812,
      cost: 0.0002,
      tokenUsage: { prompt: 100, completion: 20, total: 120 },
    });
    expect(res.error).toBeUndefined();
  });

  it('returns a MISSING_RECORDING error naming the case and how to re-record when the prompt changed', async () => {
    writeCassette(dir, cassette());
    const res = await new CassetteProvider().callApi(`${PROMPT}\nPlease hurry.`, { vars: { id: 'shipping-status' } });
    expect(res.output).toBeUndefined();
    expect(res.error).toMatch(/^MISSING_RECORDING: no cassette for case "shipping-status"/);
    expect(res.error).toContain('LLM_GATE_MODE=record RECORD_PROVIDER=');
  });

  it('does not serve another case\'s recording for the same prompt text', async () => {
    writeCassette(dir, cassette());
    const res = await new CassetteProvider().callApi(PROMPT, { vars: { id: 'other-case' } });
    expect(res.error).toMatch(/MISSING_RECORDING/);
  });

  it('rejects an unknown mode instead of falling back to replay', async () => {
    process.env.LLM_GATE_MODE = 'live';
    const res = await new CassetteProvider().callApi(PROMPT, { vars: { id: 'x' } });
    expect(res.error).toMatch(/Unknown LLM_GATE_MODE "live"/);
  });
});

describe('CassetteProvider record mode', () => {
  it('requires RECORD_PROVIDER', async () => {
    process.env.LLM_GATE_MODE = 'record';
    const res = await new CassetteProvider().callApi(PROMPT, { vars: { id: 'x' } });
    expect(res.error).toMatch(/needs RECORD_PROVIDER/);
  });

  it('forwards the prompt to a real Promptfoo provider, writes a cassette, and replay then serves it', async () => {
    // A minimal file:// provider standing in for a real API provider.
    const fake = join(dir, 'echo-provider.mjs');
    writeFileSync(
      fake,
      `export default class Echo {
         id() { return 'echo'; }
         async callApi(prompt, ctx) {
           return { output: JSON.stringify({ caseId: ctx.vars.id, chars: prompt.length }), cost: 0.0042,
                    tokenUsage: { prompt: 11, completion: 7 } };
         }
       }`,
    );
    process.env.LLM_GATE_MODE = 'record';
    process.env.RECORD_PROVIDER = `file://${fake}`;
    const recorded = await new CassetteProvider().callApi(PROMPT, { vars: { id: 'shipping-status' } });
    const expectedOutput = JSON.stringify({ caseId: 'shipping-status', chars: PROMPT.length });
    expect(recorded).toMatchObject({ output: expectedOutput, cost: 0.0042, tokenUsage: { prompt: 11, completion: 7, total: 18 } });

    const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
    expect(files).toEqual([`shipping-status.${cassetteKey(PROMPT).slice(0, 16)}.json`]);
    const saved = JSON.parse(readFileSync(join(dir, files[0]), 'utf8')) as Cassette;
    expect(saved).toMatchObject({ key: cassetteKey(PROMPT), recordedWith: `file://${fake}`, prompt: PROMPT, output: expectedOutput });
    expect(saved.latencyMs).toBeGreaterThanOrEqual(0);

    process.env.LLM_GATE_MODE = 'replay';
    const replayed = await new CassetteProvider().callApi(PROMPT, { vars: { id: 'shipping-status' } });
    expect(replayed.output).toBe(expectedOutput);
  });

  it('does not write a cassette when the real provider errors', async () => {
    const failing = join(dir, 'failing-provider.mjs');
    writeFileSync(failing, `export default class F { id() { return 'f'; } async callApi() { return { error: 'rate limited' }; } }`);
    process.env.LLM_GATE_MODE = 'record';
    process.env.RECORD_PROVIDER = `file://${failing}`;
    const res = await new CassetteProvider().callApi(PROMPT, { vars: { id: 'x' } });
    expect(res.error).toBe(`file://${failing}: rate limited`);
    expect(readdirSync(dir).filter((f) => f.endsWith('.json'))).toEqual([]);
  });
});
