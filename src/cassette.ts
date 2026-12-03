// Cassettes: recorded model responses, one JSON file per (case, rendered prompt).
// The key is the SHA-256 of the fully rendered prompt (template + vars), so any edit to the
// prompt file or to a case's inputs produces a new key and needs a new recording.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export type TokenUsage = { prompt: number; completion: number; total: number };

export type Cassette = {
  key: string;
  caseId: string;
  recordedWith: string;
  recordedAt: string;
  prompt: string;
  output: string;
  latencyMs: number;
  costUsd: number;
  tokenUsage: TokenUsage;
};

export function cassetteDir(): string {
  return resolve(process.env.LLM_GATE_CASSETTE_DIR ?? 'cassettes');
}

/** Line endings are normalized so a checkout with CRLF does not invalidate every recording. */
export function cassetteKey(renderedPrompt: string): string {
  return createHash('sha256').update(renderedPrompt.replace(/\r\n/g, '\n')).digest('hex');
}

export function cassettePath(dir: string, caseId: string, key: string): string {
  const slug = caseId.replace(/[^a-zA-Z0-9_-]+/g, '-') || 'case';
  return join(dir, `${slug}.${key.slice(0, 16)}.json`);
}

export class CassetteMismatchError extends Error {}

/** Returns the recording for this prompt, or null when none exists. */
export function readCassette(dir: string, caseId: string, key: string): Cassette | null {
  const file = cassettePath(dir, caseId, key);
  if (!existsSync(file)) return null;
  const cassette = JSON.parse(readFileSync(file, 'utf8')) as Cassette;
  if (cassette.key !== key) {
    throw new CassetteMismatchError(`${file} holds key ${cassette.key}, expected ${key}; re-record it`);
  }
  return cassette;
}

export function writeCassette(dir: string, cassette: Cassette): string {
  mkdirSync(dir, { recursive: true });
  const file = cassettePath(dir, cassette.caseId, cassette.key);
  writeFileSync(file, `${JSON.stringify(cassette, null, 2)}\n`);
  return file;
}

export function missingRecordingMessage(caseId: string, key: string): string {
  return [
    `MISSING_RECORDING: no cassette for case "${caseId}" (prompt hash ${key.slice(0, 16)}).`,
    'The prompt template or this case\'s inputs changed since the last recording.',
    'Re-record with a real model: LLM_GATE_MODE=record RECORD_PROVIDER=<promptfoo provider id> npm run eval',
    'then commit the new files in cassettes/.',
  ].join(' ');
}
