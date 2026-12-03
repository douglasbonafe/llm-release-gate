// Scripted stand-in model, used ONLY to author the committed demo cassettes offline:
//   LLM_GATE_MODE=record RECORD_PROVIDER=file://tools/scripted-model.ts npm run eval
// It returns hand-written replies from tools/scripted-responses.json, picked by the prompt's
// "Prompt version:" line and the case id. Latency and cost are derived from text length with
// illustrative rates; they are not measurements of any real model. For real recordings, point
// RECORD_PROVIDER at a real Promptfoo provider instead (see README).
import { readFileSync } from 'node:fs';

type Scripted = Record<string, Record<string, unknown>>;
const responses = JSON.parse(
  readFileSync(new URL('./scripted-responses.json', import.meta.url), 'utf8'),
) as Record<string, Scripted>;

// Illustrative rates in USD per token (0.40 / 1.60 per million).
const INPUT_RATE = 0.4e-6;
const OUTPUT_RATE = 1.6e-6;
const tokens = (text: string) => Math.ceil(text.length / 4);

export default class ScriptedModel {
  id(): string {
    return 'scripted-model';
  }

  async callApi(prompt: string, context?: { vars?: Record<string, unknown> }) {
    const version = prompt.match(/^Prompt version: (\S+)/m)?.[1];
    const caseId = String(context?.vars?.id);
    const reply = version ? responses[version]?.[caseId] : undefined;
    if (!reply) return { error: `scripted-model has no reply for version=${version} case=${caseId}` };
    const output = JSON.stringify(reply);
    const promptTokens = tokens(prompt);
    const completionTokens = tokens(output);
    return {
      output,
      latencyMs: 350 + completionTokens * 12,
      cost: Number((promptTokens * INPUT_RATE + completionTokens * OUTPUT_RATE).toFixed(6)),
      tokenUsage: { prompt: promptTokens, completion: completionTokens, total: promptTokens + completionTokens },
    };
  }
}
