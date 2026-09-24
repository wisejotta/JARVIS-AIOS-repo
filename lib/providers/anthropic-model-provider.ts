// ============================================================================
// Anthropic Model Provider
// ============================================================================
// Real implementation of the ModelProvider interface (types.ts). This is one
// of potentially several providers behind the Model Router (spec §22) — it
// has no knowledge of agents, tasks, or tools; it only turns messages into
// text. Never call this directly from the browser: ANTHROPIC_API_KEY must
// stay server-side.
// ============================================================================

import type {
  ConversationMessage,
  GenerateInput,
  GenerateOutput,
  ModelProvider,
  ModelTurnOutput,
  ToolCallingGenerateInput,
  ToolCallingModelProvider,
} from '../types';

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';

function requireApiKey(): string {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) {
    throw new Error('ANTHROPIC_API_KEY is not set — cannot use AnthropicModelProvider.');
  }
  return key;
}

interface AnthropicMessageResponse {
  content: AnthropicContentBlock[];
  usage: { input_tokens: number; output_tokens: number };
  model: string;
  stop_reason: string;
}

type AnthropicContentBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown };

/** ConversationMessage (types.ts) -> Anthropic's wire format for messages. */
function toAnthropicMessages(messages: ConversationMessage[]) {
  return messages.map((m) => ({
    role: m.role,
    content: m.content.map((block) => {
      if (block.type === 'text') return { type: 'text', text: block.text };
      if (block.type === 'tool_use') return { type: 'tool_use', id: block.id, name: block.name, input: block.input };
      return {
        type: 'tool_result',
        tool_use_id: block.toolUseId,
        content: block.content,
        is_error: block.isError ?? false,
      };
    }),
  }));
}

function mapStopReason(reason: string): ModelTurnOutput['stopReason'] {
  switch (reason) {
    case 'tool_use':
      return 'tool_use';
    case 'max_tokens':
      return 'max_tokens';
    case 'stop_sequence':
      return 'stop_sequence';
    default:
      return 'end_turn';
  }
}

export class AnthropicModelProvider implements ToolCallingModelProvider {
  async generate(input: GenerateInput): Promise<GenerateOutput> {
    const response = await fetch(ANTHROPIC_API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': requireApiKey(),
        'anthropic-version': ANTHROPIC_VERSION,
      },
      body: JSON.stringify({
        model: input.model,
        max_tokens: input.maxTokens ?? 1024,
        temperature: input.temperature,
        system: input.systemPrompt,
        messages: input.messages,
      }),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Anthropic API error (${response.status}): ${body}`);
    }

    const data = (await response.json()) as AnthropicMessageResponse;
    const text = data.content
      .filter((block): block is Extract<AnthropicContentBlock, { type: 'text' }> => block.type === 'text')
      .map((block) => block.text)
      .join('\n');

    return {
      content: text,
      inputTokens: data.usage.input_tokens,
      outputTokens: data.usage.output_tokens,
      model: data.model,
    };
  }

  async *stream(input: GenerateInput): AsyncIterable<string> {
    const response = await fetch(ANTHROPIC_API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': requireApiKey(),
        'anthropic-version': ANTHROPIC_VERSION,
      },
      body: JSON.stringify({
        model: input.model,
        max_tokens: input.maxTokens ?? 1024,
        temperature: input.temperature,
        system: input.systemPrompt,
        messages: input.messages,
        stream: true,
      }),
    });

    if (!response.ok || !response.body) {
      const body = await response.text().catch(() => '');
      throw new Error(`Anthropic API stream error (${response.status}): ${body}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const payload = line.slice('data: '.length).trim();
        if (payload === '[DONE]') return;
        try {
          const event = JSON.parse(payload);
          if (event.type === 'content_block_delta' && event.delta?.text) {
            yield event.delta.text as string;
          }
        } catch {
          // Ignore malformed/partial SSE chunks — next chunk completes them.
        }
      }
    }
  }

  async structuredOutput<T>(input: GenerateInput, schema: Record<string, unknown>): Promise<T> {
    // Anthropic doesn't have a first-class JSON-mode flag on this endpoint;
    // the reliable pattern is instructing the model via system prompt and
    // parsing defensively. Swap this for tool-enforced structured output
    // if/when that's wired up via the tools param on the messages call.
    const structuredSystemPrompt = [
      input.systemPrompt,
      'Respond with ONLY valid JSON matching this schema, no prose, no markdown fences:',
      JSON.stringify(schema),
    ]
      .filter(Boolean)
      .join('\n\n');

    const result = await this.generate({ ...input, systemPrompt: structuredSystemPrompt });
    const cleaned = result.content.replace(/^```json\s*|```$/g, '').trim();
    try {
      return JSON.parse(cleaned) as T;
    } catch (err) {
      throw new Error(
        `structuredOutput: model response was not valid JSON: ${(err as Error).message}\nRaw: ${cleaned.slice(0, 500)}`
      );
    }
  }

  async embed(_text: string): Promise<number[]> {
    throw new Error(
      'AnthropicModelProvider does not provide embeddings — use a dedicated embedding provider ' +
        '(e.g. Voyage AI, OpenAI) for lib/memory vector search.'
    );
  }

  /**
   * The propose-tool / receive-result turn used by LLMAgentRuntime. This
   * method NEVER executes a tool itself — it only asks Anthropic's API for
   * the model's next move (text and/or proposed tool calls) and returns
   * that proposal. Execution, permission checks, and approval gating all
   * happen in the caller (lib/agents/llm-runtime.ts), never here.
   */
  async generateWithTools(input: ToolCallingGenerateInput): Promise<ModelTurnOutput> {
    const response = await fetch(ANTHROPIC_API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': requireApiKey(),
        'anthropic-version': ANTHROPIC_VERSION,
      },
      body: JSON.stringify({
        model: input.model,
        max_tokens: input.maxTokens ?? 1024,
        temperature: input.temperature,
        system: input.systemPrompt,
        messages: toAnthropicMessages(input.messages),
        tools: input.tools.map((t) => ({
          name: t.name,
          description: t.description,
          input_schema: t.inputSchema,
        })),
      }),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Anthropic API error (${response.status}): ${body}`);
    }

    const data = (await response.json()) as AnthropicMessageResponse;

    const textContent = data.content
      .filter((b): b is Extract<AnthropicContentBlock, { type: 'text' }> => b.type === 'text')
      .map((b) => b.text)
      .join('\n');

    const toolCalls = data.content
      .filter((b): b is Extract<AnthropicContentBlock, { type: 'tool_use' }> => b.type === 'tool_use')
      .map((b) => ({ providerCallId: b.id, toolSlug: b.name, input: b.input }));

    return {
      textContent,
      toolCalls,
      stopReason: mapStopReason(data.stop_reason),
      inputTokens: data.usage.input_tokens,
      outputTokens: data.usage.output_tokens,
      model: data.model,
    };
  }
}
