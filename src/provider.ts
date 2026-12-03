// Promptfoo custom provider (file://src/provider.ts).
//   replay (default): answers from cassettes/ only. No network, no API key; a prompt without a
//                     recording returns a MISSING_RECORDING error that the gate reports.
//   record:           LLM_GATE_MODE=record RECORD_PROVIDER=<promptfoo provider id> forwards each
//                     prompt to that provider, measures latency and writes a cassette.
import { loadApiProvider, type VarValue } from 'promptfoo';
import {
  cassetteDir,
  cassetteKey,
  missingRecordingMessage,
  readCassette,
  writeCassette,
  type Cassette,
} from './cassette.ts';

type CallContext = { vars?: Record<string, unknown> };
type ProviderResult = {
  output?: string;
  error?: string;
  latencyMs?: number;
  cost?: number;
  tokenUsage?: TokenUsageOut;
  metadata?: Record<string, unknown>;
};
type TokenUsageOut = { prompt: number; completion: number; total: number };
type RealProvider = Awaited<ReturnType<typeof loadApiProvider>>;

export default class CassetteProvider {
  private realProvider?: Promise<RealProvider>;

  id(): string {
    return 'cassette';
  }

  async callApi(prompt: string, context?: CallContext): Promise<ProviderResult> {
    const caseId = String(context?.vars?.id ?? 'case');
    const key = cassetteKey(prompt);
    const mode = process.env.LLM_GATE_MODE ?? 'replay';
    if (mode === 'replay') return this.replay(caseId, key);
    if (mode === 'record') return this.record(caseId, key, prompt, context?.vars);
    return { error: `Unknown LLM_GATE_MODE "${mode}" (use replay or record)` };
  }

  private replay(caseId: string, key: string): ProviderResult {
    const cassette = readCassette(cassetteDir(), caseId, key);
    if (!cassette) return { error: missingRecordingMessage(caseId, key) };
    return toResult(cassette);
  }

  private async record(
    caseId: string,
    key: string,
    prompt: string,
    vars?: Record<string, unknown>,
  ): Promise<ProviderResult> {
    const providerId = process.env.RECORD_PROVIDER;
    if (!providerId) return { error: 'LLM_GATE_MODE=record needs RECORD_PROVIDER (e.g. openai:chat:<model>)' };
    this.realProvider ??= loadApiProvider(providerId, { basePath: process.cwd() });
    const provider = await this.realProvider;

    const started = performance.now();
    // vars are passed through so file-based providers (tools/scripted-model.ts) can see the case id.
    const response = await provider.callApi(prompt, { prompt: { raw: prompt, label: caseId }, vars: (vars ?? {}) as Record<string, VarValue> });
    const latencyMs = Math.round(performance.now() - started);
    if (response.error) return { error: `${providerId}: ${response.error}` };

    const usage = response.tokenUsage ?? {};
    const cassette: Cassette = {
      key,
      caseId,
      recordedWith: providerId,
      recordedAt: new Date().toISOString(),
      prompt,
      output: typeof response.output === 'string' ? response.output : JSON.stringify(response.output),
      latencyMs: response.latencyMs ?? latencyMs,
      costUsd: response.cost ?? 0,
      tokenUsage: {
        prompt: usage.prompt ?? 0,
        completion: usage.completion ?? 0,
        total: usage.total ?? (usage.prompt ?? 0) + (usage.completion ?? 0),
      },
    };
    writeCassette(cassetteDir(), cassette);
    return toResult(cassette);
  }
}

function toResult(c: Cassette): ProviderResult {
  return {
    output: c.output,
    latencyMs: c.latencyMs,
    cost: c.costUsd,
    tokenUsage: c.tokenUsage,
    metadata: { cassette: c.key.slice(0, 16), recordedWith: c.recordedWith },
  };
}
